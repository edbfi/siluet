import type { PricingFeeds } from "../../../shared/pricing/feeds";
import type { Installation } from "../../db/installation";
import { readPromptStorageIn } from "../../db/prompt-storage";
import type { PromptClaims } from "../prompts/claims";
import type { DerivedLiveRequest } from "./derived";
import type { createQueueDrafts, Editor, RequestDraft } from "./draft-queue";
import {
	claimNanoIn,
	type NanoClaim,
	type NanoContext,
	nanoAcceptanceIn,
	reviewNanoIn,
} from "./nano-continuation";

export type NanoDispatch = (context: NanoContext, claim: NanoClaim) => Promise<void>;
const invalid = { error: "invalid" } as const;

export function nanoAdmission(
	installation: Installation,
	members: ReturnType<typeof createQueueDrafts>,
	base: Omit<NanoContext, "installation" | "owner" | "feeds" | "verify">,
	loadFeeds: (now: number) => Promise<PricingFeeds>,
	prompts?: PromptClaims,
	dispatch?: NanoDispatch,
) {
	async function review(
		owner: string,
		live: DerivedLiveRequest,
		continues: string,
		editor?: Editor,
	) {
		if (!dispatch) return invalid;
		const context = { ...base, installation, owner, feeds: await loadFeeds(base.now()) };
		let draft: RequestDraft;
		return members.issue(
			owner,
			editor,
			() => draft,
			async (tx) => {
				const offer = await reviewNanoIn(tx, context, live, continues);
				if (!offer) return invalid;
				const { batchDraft, ...display } = offer;
				draft = batchDraft;
				return display;
			},
		);
	}

	async function submit(
		owner: string,
		live: DerivedLiveRequest,
		continues: string,
		editor?: Editor,
	) {
		if (!live.acceptUnknown) return invalid;
		const verify: NonNullable<NanoContext["verify"]> = (...args) => members.verify(editor, ...args);
		const accepted = await installation.use((db) =>
			nanoAcceptanceIn(db, { owner, verify }, live, continues),
		);
		if (!accepted) return invalid;
		const { id } = accepted;
		const replay = () => ({ jobId: id });
		if (accepted.replay) return replay();
		if (!dispatch) return invalid;
		const context = { ...base, installation, owner, verify, feeds: await loadFeeds(base.now()) };
		const ticket = prompts?.enter();
		if (ticket === null) return { error: "closing" } as const;
		let draft: RequestDraft;
		const claimed = await members
			.claim(
				owner,
				editor,
				id,
				() => draft,
				async (tx) => {
					const result = await claimNanoIn(tx, context, live, continues);
					if (!result) return { error: "stale" as const };
					if (result.until !== undefined)
						return { error: "cooldown" as const, until: result.until };
					if (!result.dispatch) return replay();
					draft = result.batchDraft;
					return {
						key: id,
						claim: result.dispatch,
						listedAt: result.listedAt,
						currentEvidence: () =>
							base.now() < result.cutoff && !result.reader?.aborted && !!base.pins(),
						storage: prompts && (await readPromptStorageIn(tx)),
						snapshot: result.snapshot,
					};
				},
			)
			.then((result) => {
				if ("storage" in result && result.storage)
					prompts?.save(id, result.storage, result.snapshot);
				return result;
			})
			.finally(() => ticket?.leave());
		if (!("claim" in claimed) || !claimed.claim) return claimed;
		const claim = claimed.claim;
		await members.dispatch(id, () => dispatch(context, claim));
		return { jobId: id };
	}
	return { review, submit };
}
