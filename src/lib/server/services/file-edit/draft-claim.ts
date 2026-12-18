import { isFlashEditKey } from "../../../shared/media-catalog/registry";
import { type CopyKey, claimDraftMember } from "../../db/draft-batch";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { extensionEnabled } from "../../db/runtime-installation";
import { extensionUploadModel } from "../../providers/toapis/file-edit";
import {
	type FileStages,
	type PinnedClaim,
	StageError,
	type StageMode,
} from "../media-staging/stages";
import { isExtensionClaim } from "../queue/contracts/seedance-extension";
import type { createDraftBatches, DraftScope } from "./draft-batches";
import { checkedDraft, type DraftInput, draftFiles, type ResolvedDraft } from "./draft-identity";
import type { DraftTerms } from "./numbered-copies";

type Claim = {
	scope: DraftScope;
	draft: DraftInput;
	terms: DraftTerms;
	job: string;
	binding: string;
	acceptUploadCost: boolean;
	checkAdmission?: () => void;
};
type Entry = {
	ready: Promise<PinnedClaim>;
	index: number;
	remaining: Set<number>;
	verifyBeforeGrant: boolean;
};
const identity = ({ batch, file, copy }: CopyKey) => JSON.stringify([batch, file, copy]);

/**
 * Transfer custody belongs to a numbered copy, independently of the member that
 * first reserved it. Only a new reservation pins a stage. A member reusing a copy
 * still validates every attachment, including repeated positions.
 */
export function createDraftClaims(
	db: Installation,
	stages: FileStages,
	runtime: string,
	batches: ReturnType<typeof createDraftBatches>,
	now = Date.now,
) {
	const transfers = new Map<string, Entry>();
	async function settle(key: CopyKey) {
		const id = identity(key);
		const entry = transfers.get(id);
		if (!entry) return;
		transfers.delete(id);
		const { ready, index, remaining } = entry;
		const held = await ready;
		await held.releaseStage(index);
		remaining.delete(index);
		if (!remaining.size) await held.release();
	}
	return {
		async transfer(key: CopyKey) {
			const id = identity(key);
			const entry = transfers.get(id);
			if (!entry) return;
			const held = await entry.ready;
			if (transfers.get(id) === entry)
				return { held, index: entry.index, verifyBeforeGrant: entry.verifyBeforeGrant };
		},
		settle,
		/** Run after exact replay and signature validation. The caller rechecks any competing
		 * winner on joined or refusal. Observe edits and change open batches under db.use. */
		async claim(
			{ scope, draft, terms, job, binding, acceptUploadCost, checkAdmission }: Claim,
			insert: (
				tx: InstallationTransaction,
				valid: () => boolean,
				modes: StageMode[],
			) => Promise<boolean>,
			joined?: (keys: readonly CopyKey[], draft: ResolvedDraft, distinctFiles: number) => void,
		) {
			if (isExtensionClaim(draft) && !extensionEnabled(db)) return "refused" as const;
			const files = draftFiles(draft);

			if (files.length !== terms.slots.length) return "changed" as const;
			const descriptors = draft.slots.flatMap((slot) => (slot.kind === "file" ? [slot.stage] : []));
			const retainAttachments = files.map(({ first }, i) =>
				identity({ batch: terms.batch, file: first, copy: terms.slots[i].copy }),
			);
			const indexes = new Set<number>();
			const reservations: CopyKey[] = [];
			const ready = Promise.withResolvers<PinnedClaim>();
			let position = 0;
			const refusal: { reason: "busy" | "changed" | "refused" } = { reason: "refused" };
			const result = await stages.claimAll(
				scope,
				descriptors,
				binding,
				(valid, durable, modes) =>
					db.use(async (connection) => {
						const resolved = checkedDraft(draft, modes);
						const { provider, model, route, operation } = resolved;
						const verifyBeforeGrant =
							isFlashEditKey({ provider, model, route, operation }) ||
							!!extensionUploadModel(resolved);
						const plan = batches.prepare(scope, resolved, terms, job, acceptUploadCost);
						if (typeof plan === "string") {
							refusal.reason = plan;
							return false;
						}
						try {
							for (const key of plan.reservations) {
								indexes.add(files.findIndex((slot) => slot.position === key.file));
								reservations.push(key);
							}
							const won = await durable(() =>
								connection.transaction(
									async (tx) => {
										if (!(await insert(tx, valid, modes))) return false;
										position = await claimDraftMember(
											tx,
											runtime,
											job,
											terms.batch,
											plan.assignments,
											now,
											extensionEnabled(db),
										);
										checkAdmission?.();
										if (!valid()) throw new StageError("Review expired.");
										if (position !== plan.position) throw new Error("Draft claim changed.");
										return true;
									},
									{ behavior: "immediate" },
								),
							);
							if (won) {
								plan.commit();
								joined?.(
									reservations,
									resolved,
									files.filter(({ first, position }) => first === position).length,
								);
								// A fenced Leave can run before claimAll hands the stage back.
								// Register custody before the next database operation can see it.
								for (const index of indexes)
									transfers.set(retainAttachments[index], {
										ready: ready.promise,
										index,
										verifyBeforeGrant,
										remaining: indexes,
									});
							}
							return won;
						} finally {
							plan.abort();
						}
					}),
				{ retainAttachments, transfers: indexes },
			);
			if ("joined" in result || "stale" in result) return result;
			if ("refused" in result) return refusal.reason;
			if (!indexes.size) await result.held.release();
			else ready.resolve(result.held);

			return { position, reservations };
		},
		async close() {
			const handles = new Set([...transfers.values()].map(({ ready }) => ready));
			transfers.clear();
			await Promise.all([...handles].map(async (ready) => (await ready).release()));
		},
	};
}
