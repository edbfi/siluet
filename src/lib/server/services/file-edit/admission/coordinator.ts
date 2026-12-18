import type { CleaningSetting } from "../../../../shared/media-staging/cleaning";
import {
	DraftContractChanged,
	DraftDispatchFull,
	DraftReceiptExpired,
} from "../../../db/draft-batch";
import type { Installation } from "../../../db/installation";
import { extensionEnabled } from "../../../db/runtime-installation";
import { recordCopyLine } from "../../diagnostics/copy-events";
import type { RecordInput } from "../../diagnostics/redaction";
import { type FileStages, StageError } from "../../media-staging/stages";
import { changed } from "../acceptance";
import type { fileDispatcher } from "../dispatch";
import type { createDraftBatches } from "../draft-batches";
import { createDraftClaims } from "../draft-claim";
import { draftIdentity, type ResolvedDraft } from "../draft-identity";
import { createDraftLine } from "../draft-line";
import { accepted, type FileScope, fileDraft } from "../draft-review";
import { sizeRefusal } from "../staged-files";
import { fileWaitingLine } from "../waiting-line";
import { type Answer, busy, closing, dispatchFull, invalid, stale, unavailable } from "./answer";
import { type ClaimContext, createFileClaim } from "./claim";
import type { Admission } from "./plan";

// At most this many joined contenders re-enter admission after a winner rolled back.
const admissions = 3;

export type DraftDispatch = {
	batches: ReturnType<typeof createDraftBatches>;
	schedule: Parameters<typeof createDraftLine>[4];
	options: Parameters<typeof createDraftLine>[5];
};

type AdmissionContext = Omit<ClaimContext, "isClosed"> & {
	db: Installation;
	stages: FileStages;
	dispatch: ReturnType<typeof fileDispatcher> | DraftDispatch;
	readCleaning: () => Promise<CleaningSetting>;
	record: (event: RecordInput) => void;
	shutdown?: AbortSignal;
};

export function createFileAdmission({
	db,
	stages,
	dispatch,
	readCleaning,
	record,
	shutdown,
	...context
}: AdmissionContext) {
	const { nonce, now, loadFeeds, prompts } = context;
	// Only one coordinator may grant uploads against this runtime's provider slots.
	const drafts = typeof dispatch === "function" ? undefined : dispatch;
	const claims = drafts && createDraftClaims(db, stages, nonce, drafts.batches, now);
	const draftLine =
		drafts &&
		claims &&
		createDraftLine(db, nonce, drafts.batches, claims, drafts.schedule, {
			...drafts.options,
			record,
			now,
			...(shutdown && { shutdown }),
		});
	const active = new Set<Promise<unknown>>();
	// Identical authenticated first uses share one admission and one answer.
	const admitting = new Map<string, Promise<Answer>>();
	let closed = !!shutdown?.aborted;
	const isClosed = () => closed;
	const claimContext = { ...context, isClosed };
	const stopping = new AbortController();
	if (closed) stopping.abort();
	const line = drafts ? undefined : fileWaitingLine(db, nonce, now, isClosed, record);
	shutdown?.addEventListener(
		"abort",
		() => {
			closed = true;
			stopping.abort();
			line?.wake();
		},
		{ once: true },
	);
	async function leave(id: string) {
		return draftLine ? draftLine.leave(id) : line ? line.leave(id) : ("unavailable" as const);
	}
	function supervise<T>(work: Promise<T>) {
		active.add(work);
		void work.then(
			() => active.delete(work),
			() => active.delete(work),
		);
		return work;
	}

	async function admit(scope: FileScope, plan: Admission): Promise<Answer> {
		const { id, binding, live, lookup, replay } = plan;
		if (scope.pending || ("extension" in plan.send && !extensionEnabled(db))) return invalid;
		const proof = plan.proof;
		const key = `${id}\n${binding}`;
		const shared = admitting.get(key);
		if (shared) return shared;
		const claim = createFileClaim(scope, plan, claimContext);
		const { provider, model, positionsOf } = claim;
		const admission = (async () => {
			// Before answering any refusal, a winner that committed meanwhile is replayed.
			const refuse = async (answer: Answer) => {
				const winner = await lookup();
				return winner ? replay(winner) : answer;
			};
			const ticket = prompts?.enter();
			if (ticket === null) return refuse(closing);
			try {
				return await claimAttempts(refuse);
			} finally {
				ticket?.leave();
			}
		})();
		async function claimAttempts(refuse: (answer: Answer) => Promise<Answer>): Promise<Answer> {
			for (let attempt = 0; attempt < admissions; attempt++) {
				if (closed) return refuse(closing);
				const tooLarge = sizeRefusal(live, plan.references);
				if (tooLarge) return refuse(tooLarge);
				const saved = await claim.readCredential();
				if (!saved) return refuse(unavailable);
				const cleaning = await readCleaning().catch(() => null);
				if (!cleaning) return refuse(unavailable);
				let transaction: ReturnType<typeof claim.transaction> | undefined;
				try {
					// A video claim rechecks its signed rate when the claim consumes the staged files.
					const feeds = plan.video ? {} : await loadFeeds(now());
					const editor = accepted(scope);
					if (drafts && !editor) return refuse(stale());
					if (scope.batch && (!editor || !claims || !draftLine)) return refuse(invalid);
					transaction = claim.transaction(saved, feeds, editor);
					const { insert, checkAdmission, dispatch: committed } = transaction;
					if (editor && claims && draftLine) {
						const draft = fileDraft(editor, plan.send.slots, plan, saved.revision, cleaning);
						if (!draft) return refuse(invalid);
						let verified: ResolvedDraft | undefined;
						const result = await claims.claim(
							{
								scope: { ...scope, ...editor },
								draft,
								terms: editor.terms,
								job: id,
								binding,
								acceptUploadCost: editor.acceptUploadCost,
								checkAdmission,
							},
							(tx, valid, modes) =>
								insert(
									tx,
									valid,
									plan.claimed.map(
										({ stage }) =>
											modes[
												plan.send.files.findIndex((file) => file.stage.handle === stage.handle)
											],
									),
								),
							(keys, resolved, files) => {
								verified = {
									...resolved,
									contract: committed().contract,
								};
								const actor = {
									id,
									provider,
									model,
									operation: plan.key.operation,
									contract: verified.contract,
									files,
								};
								for (const key of keys) recordCopyLine(record, actor, key, "upload.waiting");
							},
						);
						if (typeof result === "string")
							return refuse(
								result === "busy"
									? dispatchFull
									: result === "changed" &&
											(proof || !editor.terms.requiresUploadConsent || editor.acceptUploadCost)
										? changed("batch")
										: transaction.refused,
							);
						if ("joined" in result) {
							const winner = await lookup();
							if (winner) return replay(winner);
							continue;
						}
						if ("stale" in result)
							return refuse(
								closed
									? closing
									: stale(result.stale.map((index) => plan.send.files[index].position)),
							);
						if (!verified) throw new Error("Missing committed file draft");
						claim.savePrompt();
						await draftLine.add({
							job: id,
							batch: editor.terms.batch,
							key: saved.key,
							live: committed().send,
							draft: verified,
							fingerprint: draftIdentity(verified).fingerprint,
						});
						return { jobId: id };
					}
					const { send } = plan;
					if ("extension" in send || !line || typeof dispatch !== "function")
						return refuse(invalid);
					const result = await stages.claimAll(
						scope,
						plan.claimed.map(({ stage }) => stage),
						binding,
						(valid, durable, modes) =>
							db.use((tx) =>
								durable(() =>
									tx.transaction((trx) => insert(trx, valid, modes), { behavior: "immediate" }),
								).then((committed) => {
									// Record only after commit and before Leave can see the row.
									if (committed)
										line.joined(
											{ id, provider, model, operation: plan.key.operation },
											plan.uploads,
										);
									return committed;
								}),
							),
					);
					if ("held" in result) {
						// Queued before the claim leaves admission, so shutdown drains it.
						claim.savePrompt();
						await line.add(id, {
							held: result.held,
							run: (held) => dispatch(id, saved.key, send, held, () => closed, stopping.signal),
						});
						return { jobId: id };
					}
					// The identical winner rolled back without a job: admit again.
					if ("joined" in result) {
						const winner = await lookup();
						if (winner) return replay(winner);
						continue;
					}
					// A shutdown during the claim wins over stages that expired meanwhile.
					if ("stale" in result) return refuse(closed ? closing : stale(positionsOf(result.stale)));
				} catch (error) {
					if (error instanceof DraftContractChanged) return refuse(stale());
					if (error instanceof DraftDispatchFull) return refuse(dispatchFull);
					if (error instanceof DraftReceiptExpired)
						return refuse(closed ? closing : changed("batch"));
					if (error instanceof StageError && error.message === "Upload busy · nothing sent")
						return refuse(busy);
					if (!(error instanceof StageError)) throw error;
				}
				return refuse(transaction?.refused ?? stale());
			}
			return refuse(busy);
		}
		admitting.set(key, admission);
		try {
			return await admission;
		} finally {
			admitting.delete(key);
		}
	}
	return {
		admit,
		supervise,
		isClosed,
		drafts,
		lifecycle: {
			async close() {
				closed = true;
				stopping.abort();
				line?.wake();
				while (active.size) await Promise.allSettled(active);
				await Promise.all([line?.close(), draftLine?.close()]);
			},
			commitUnreadable: draftLine?.commitUnreadable,
			credentialsChanged: async () => {
				await Promise.all([line?.wake(), draftLine?.credentialsChanged()]);
			},
			leave: (id: string) => (closed ? Promise.resolve("closing" as const) : supervise(leave(id))),
		},
	};
}
