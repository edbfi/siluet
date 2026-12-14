import { timingSafeEqual } from "node:crypto";
import { claimDraftMember, DraftDispatchFull } from "../../db/draft-batch";
import { finishDraftSend } from "../../db/draft-send";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { readCleaningIn } from "../../db/media-cleaning";
import type { createDraftBatches } from "../file-edit/draft-batches";
import type { ResolvedDraft } from "../file-edit/draft-identity";
import { type AcceptedComposer, type Composer, draftReview } from "../file-edit/draft-review";
import type { reviewSigner } from "./review-signature";

export type QueueDrafts = { batches: ReturnType<typeof createDraftBatches>; runtime: string };
export type Editor = (Composer | AcceptedComposer) & { session: string };
type RequestDraft = Pick<ResolvedDraft, "provider" | "model" | "operation" | "route"> & {
	body: object;
	contract: string | null;
	credentialRevision: number;
};
const stale = { error: "stale" } as const;
const invalid = { error: "invalid" } as const;
class Changed extends Error {}

/** The validated wire body already includes every ordered URL and role, including references
 * split across multiple fields. It contains neither a job correlation ID nor any local slot. */
async function resolveDraft(
	tx: Pick<InstallationTransaction, "get">,
	{ body, ...key }: RequestDraft,
): Promise<ResolvedDraft> {
	const input = "input" in body && body.input && typeof body.input === "object" ? body.input : body;
	return {
		...key,
		options: { body },
		prompt: "prompt" in input && typeof input.prompt === "string" ? input.prompt : "",
		slots: [],
		cleaning: await readCleaningIn(tx),
	};
}

export function createQueueDrafts(
	db: Installation,
	sign: Awaited<ReturnType<typeof reviewSigner>>,
	drafts: QueueDrafts | undefined,
	now: () => number,
) {
	const review = drafts && draftReview(drafts.batches, sign);
	return {
		async observe(owner: string, editor: Editor) {
			if (!drafts) return "invalid";
			const status = await db.use(async () => drafts.batches.observe({ ...editor, owner }));
			return status === "ok" ? null : status === "busy" ? "busy" : "stale";
		},
		async issue<T extends { token: string }>(
			owner: string,
			editor: Editor | undefined,
			draft: RequestDraft,
			display: T | (() => T | typeof invalid),
		) {
			const render = () => (typeof display === "function" ? display() : display);
			if (!editor) return render();
			if (!review || editor.attachments.length) return invalid;
			return db.use(async (tx) => {
				const resolved = await resolveDraft(tx, draft);
				const shown = render();
				if ("error" in shown) return shown;
				const [id, digest, signature] = shown.token.split(".");
				const issued = review.issue({ ...editor, owner }, resolved, signature);
				if (typeof issued === "string")
					return issued === "busy" ? ({ error: "busy" } as const) : stale;
				return { ...shown, token: [id, digest, issued.signature].join("."), batch: issued.batch };
			});
		},
		verify(editor: Editor | undefined, signed: string, original: string, accepted: string) {
			let expected = original;
			let binding = accepted;
			if (editor) {
				if (
					!review ||
					!("terms" in editor) ||
					editor.attachments.length ||
					editor.acceptUploadCost ||
					editor.terms.requiresUploadConsent
				)
					return null;
				expected = review.signature(editor, original);
				binding = review.binding(editor, accepted);
			}
			return timingSafeEqual(Buffer.from(signed), Buffer.from(expected)) ? binding : null;
		},
		/** Replay and operation checks run first. Only the inserting transaction returns the
		 * dispatch key. A refused membership must roll back that insert, and a committed
		 * plan must be visible to the next db.use caller. */
		claim<T extends { key: string; quoteExpiry?: number } | { error: string } | { jobId: string }>(
			owner: string,
			editor: Editor | undefined,
			job: string,
			draft: RequestDraft | null,
			insert: (tx: InstallationTransaction) => Promise<T>,
		) {
			return db.use(async (connection) => {
				let plan: Exclude<ReturnType<QueueDrafts["batches"]["prepare"]>, string> | undefined;
				try {
					const result = await connection.transaction(
						async (tx) => {
							const value = await insert(tx);
							if (!("key" in value) || !draft) return value;
							// A price can expire during the final draft writes. Refuse before commit.
							const checked = () => {
								if (value.quoteExpiry !== undefined && now() >= value.quoteExpiry)
									throw new Changed();
								return value;
							};
							if (!editor) {
								// A tab without a composer can only create an isolated single job.
								// Its signed job ID fixes the batch and it still takes a dispatch place.
								if (drafts) await claimDraftMember(tx, drafts.runtime, job, job, [], now);
								return checked();
							}
							if (!drafts || !("terms" in editor)) throw new Changed();
							const prepared = drafts.batches.prepare(
								{ ...editor, owner },
								await resolveDraft(tx, draft),
								editor.terms,
								job,
							);
							if (prepared === "changed") throw new Changed();
							if (prepared === "busy") throw new DraftDispatchFull();
							plan = prepared;
							const position = await claimDraftMember(
								tx,
								drafts.runtime,
								job,
								editor.terms.batch,
								[],
								now,
							);
							if (position !== plan.position) throw new Changed();
							return checked();
						},
						{ behavior: "immediate" },
					);
					plan?.commit();
					return result;
				} catch (error) {
					if (error instanceof Changed) return stale;
					if (error instanceof DraftDispatchFull) return { error: "dispatch-full" } as const;
					throw error;
				} finally {
					plan?.abort();
				}
			});
		},
		async dispatch(id: string, send: () => Promise<void>) {
			try {
				await send();
			} finally {
				if (drafts)
					await db.use(async (connection) => {
						const released = await connection.transaction(
							(tx) => finishDraftSend(tx, drafts.runtime, id, now()),
							{ behavior: "immediate" },
						);
						if (released) drafts.batches.release(id);
					});
			}
		},
	};
}
