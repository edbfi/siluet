import { timingSafeEqual } from "node:crypto";
import { isFresh } from "../../../shared/providers/inventory";
import { claimDraftMember, DraftContractChanged, DraftDispatchFull } from "../../db/draft-batch";
import { finishDraftSend, persistTaskHold } from "../../db/draft-send";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { readCleaningIn } from "../../db/media-cleaning";
import type { createDraftBatches } from "../file-edit/draft-batches";
import type { ResolvedDraft } from "../file-edit/draft-identity";
import { type AcceptedComposer, type Composer, draftReview } from "../file-edit/draft-review";
import { awaitingPrivacyHold } from "../jobs/live-submissions";
import type { reviewSigner } from "./review-signature";

export type QueueDrafts = { batches: ReturnType<typeof createDraftBatches>; runtime: string };
export type Editor = (Composer | AcceptedComposer) & { session: string };
export type RequestDraft = Pick<ResolvedDraft, "provider" | "model" | "operation" | "route"> & {
	body: object;
	contract: string | null;
	credentialRevision: number;
};
const stale = { error: "stale" } as const;
const invalid = { error: "invalid" } as const;
class Changed extends Error {}

/** The validated wire body already includes every ordered URL and role, including references
 * split across multiple fields. It contains neither a job correlation ID nor any local slot. */
function resolveDraft(
	cleaning: ResolvedDraft["cleaning"],
	{ body, ...key }: RequestDraft,
): ResolvedDraft {
	const input = "input" in body && body.input && typeof body.input === "object" ? body.input : body;
	return {
		...key,
		options: { body },
		prompt: "prompt" in input && typeof input.prompt === "string" ? input.prompt : "",
		slots: [],
		cleaning,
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
		async issue<T extends { token: string } | { inspection: true }>(
			owner: string,
			editor: Editor | undefined,
			draft: RequestDraft | ((digest: string) => RequestDraft),
			display:
				| T
				| ((
						tx: Pick<InstallationTransaction, "get">,
				  ) => T | typeof invalid | Promise<T | typeof invalid>),
		) {
			const render = async (tx: Pick<InstallationTransaction, "get">) =>
				typeof display === "function" ? display(tx) : display;
			if (!editor) return db.use(render);
			if (!review || editor.attachments.length) return invalid;
			return db.use(async (tx) => {
				const cleaning = await readCleaningIn(tx);
				const shown = await render(tx);
				if (!("token" in shown)) return shown;
				const [id, digest, signature] = shown.token.split(".");
				// Flash binds the terms signed after the cleaning read into its draft identity.
				const resolved = resolveDraft(
					cleaning,
					typeof draft === "function" ? draft(digest) : draft,
				);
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
		claim<
			T extends
				| {
						key: string;
						quoteExpiry?: number;
						listedAt?: number;
						currentEvidence?: () => boolean;
						/** Check the composer without joining its draft or taking a dispatch place. */
						standalone?: boolean;
				  }
				| { error: string }
				| { jobId: string },
		>(
			owner: string,
			editor: Editor | undefined,
			job: string,
			draft: RequestDraft | (() => RequestDraft) | null,
			insert: (tx: InstallationTransaction) => Promise<T>,
		) {
			return db.use(async (connection) => {
				let plan: Exclude<ReturnType<QueueDrafts["batches"]["prepare"]>, string> | undefined;
				try {
					const result = await connection.transaction(
						async (tx) => {
							const value = await insert(tx);
							if (!("key" in value)) return value;
							// Price and inventory evidence can expire during the final writes. Refuse before commit.
							const checked = () => {
								const at = now();
								if (
									(value.currentEvidence && !value.currentEvidence()) ||
									(value.quoteExpiry !== undefined && at >= value.quoteExpiry) ||
									(value.listedAt !== undefined && !isFresh(value.listedAt, at))
								)
									throw new Changed();
								return value;
							};
							// A live batch claims its listing once, without a draft member.
							if (!draft) return checked();
							if (!editor) {
								// A tab without a composer can only create an isolated single job.
								// Its signed job ID fixes the batch and it still takes a dispatch place.
								if (drafts && !value.standalone)
									await claimDraftMember(tx, drafts.runtime, job, job, [], now);
								return checked();
							}
							if (!drafts || !("terms" in editor)) throw new Changed();
							const prepared = drafts.batches.prepare(
								{ ...editor, owner },
								resolveDraft(
									await readCleaningIn(tx),
									typeof draft === "function" ? draft() : draft,
								),
								editor.terms,
								job,
							);
							if (prepared === "changed") throw new Changed();
							if (prepared === "busy") throw new DraftDispatchFull();
							if (value.standalone) {
								prepared.abort();
								return checked();
							}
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
					if (error instanceof Changed || error instanceof DraftContractChanged) return stale;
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
				if (awaitingPrivacyHold(db.id, id)) {
					// These jobs have no file slots. The runner is done even if the local
					// write needs a retry. SQL still counts its place until that commit.
					drafts?.batches.release(id);
					await persistTaskHold(db, now(), id);
				} else if (drafts)
					await db.use(async (connection) => {
						await connection.transaction((tx) => finishDraftSend(tx, drafts.runtime, id, now()), {
							behavior: "immediate",
						});
						// Another handle may already have finalized the durable member.
						drafts.batches.release(id);
					});
			}
		},
	};
}
