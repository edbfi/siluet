import {
	type CopyKey,
	type DraftStop,
	draftAssignments,
	releaseDraftMember,
} from "../../db/draft-batch";
import {
	type Attempt,
	draftUploadOwner,
	endDraftUpload,
	settleDraftHold,
	stopDraftUpload,
} from "../../db/draft-copy";
import {
	type DraftDispatchAction,
	draftReserver,
	eligibleDraftGrant,
	reconcileDraftDispatch,
} from "../../db/draft-dispatch";
import type { FileLineJob, StopFileJob } from "../../db/file-attempt";
import type { StatusCommit } from "../../db/image-job-store";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { extensionEnabled } from "../../db/runtime-installation";
import type { createDraftBatches } from "./draft-batches";
import type { createDraftClaims } from "./draft-claim";
import type { Receipt } from "./numbered-copies";
import { receiptUse } from "./receipt";

type Changes = Awaited<ReturnType<typeof reconcileDraftDispatch>>;
type Outcome = Receipt | "unknown" | "rejected" | "unusable";

/** Publish committed copy changes before admitting another claim. Drop scratch
 * outside db.use, since returning scratch can itself need the connection. */
export function createDraftDispatch(
	db: Installation,
	owner: string,
	batches: ReturnType<typeof createDraftBatches>,
	claims: ReturnType<typeof createDraftClaims>,
	now = Date.now,
	observer?: {
		cancelled: (actor: FileLineJob, key: CopyKey) => void;
		expired: (key: CopyKey) => void;
		changed: () => void;
	},
) {
	async function update<T extends { changes?: Changes } | undefined>(
		work: (tx: InstallationTransaction) => Promise<T>,
		publish?: (result: NonNullable<T>) => void,
	) {
		const result = await db.use(async (connection) => {
			const cancellations: { actor: FileLineJob; key: CopyKey }[] = [];
			const committed = await connection.transaction(
				async (tx) => {
					const result = await work(tx);
					if (observer && result?.changes)
						for (const key of result.changes.cancelled) {
							const actor = await draftReserver(tx, key);
							if (actor) cancellations.push({ actor, key });
						}
					return result;
				},
				{ behavior: "immediate" },
			);
			if (committed?.changes) {
				publish?.(committed);
				for (const key of committed.changes.cancelled) batches.retire(key, "cancelled");
				for (const key of committed.changes.retired) {
					batches.retire(key, key.reason);
					if (key.reason === "expired") observer?.expired(key);
				}
				for (const { actor, key } of cancellations) observer?.cancelled(actor, key);
				if (committed.changes.stopped.length || committed.changes.retired.length)
					observer?.changed();
			}
			return committed;
		});
		if (result?.changes) await Promise.all(result.changes.cancelled.map(claims.settle));
		return result;
	}
	// A status can arrive long after the member released its dispatch place.
	// Only the winning read token can retire the exact copy used at handoff.
	const commitUnreadable: StatusCommit = async (write) => {
		const result = await update(async (tx) => {
			const recorded = await write(tx);
			if (!recorded) return;
			const { job } = recorded;
			if (job.file_owner !== owner || !job.task_id) return { recorded, changes: undefined };
			const slots = await draftAssignments(tx, job.id);
			const [first] = slots;
			const time = now();
			// A public URL leaves a gap. The reason names no position, so
			// every reference must resolve to the same numbered upload.
			if (
				!first?.used ||
				first.retired ||
				(first.expires_at !== null && first.expires_at <= time) ||
				slots.length !== job.file_references ||
				slots.some((s) => s.file !== first.file || s.copy !== first.copy)
			)
				return { recorded, changes: undefined };
			const key = { batch: first.batch_id, file: first.file, copy: first.copy };
			const changes = await reconcileDraftDispatch(tx, owner, time, { kind: "unreadable", key });
			return { recorded, changes };
		});
		return result?.recorded;
	};
	return {
		commitUnreadable,
		async reconcile(
			action?: DraftDispatchAction,
			beforeGrant?: (
				tx: InstallationTransaction,
			) => Promise<{ job: string; reason: DraftStop } | undefined>,
		) {
			const { changes } = await update(async (tx) => {
				const time = now();
				const blocked =
					action?.kind === "grant" && !(await eligibleDraftGrant(tx, owner, action.key, time));
				const refused = !blocked && action?.kind === "grant" ? await beforeGrant?.(tx) : undefined;
				return {
					changes: await reconcileDraftDispatch(
						tx,
						owner,
						time,
						blocked ? undefined : refused ? { kind: "stop", ...refused } : action,
						extensionEnabled(db),
					),
				};
			});
			return changes;
		},
		/** A ready receipt has already passed the operation's per-slot checks. */
		async finish(marker: Attempt, outcome: Outcome, pendingHold?: number, throttledUntil?: number) {
			const result = await update(
				async (tx) => {
					const grant = await draftUploadOwner(tx, owner, marker);
					if (!grant) return;
					const time = now();
					const receipt = typeof outcome === "string" ? undefined : outcome;
					const use = receipt && receiptUse(grant.provider, receipt, time);
					const end =
						typeof outcome === "string"
							? outcome
							: use === "expired"
								? "unusable"
								: use === "first-use-only"
									? "first-use"
									: "stored";
					const stored = end === "stored" || end === "first-use";
					if (
						!(await endDraftUpload(tx, owner, marker, end, time, {
							expiresAt: stored ? receipt?.expiresAt : undefined,
						}))
					)
						return;
					const changes = await reconcileDraftDispatch(
						tx,
						owner,
						time,
						pendingHold !== undefined || throttledUntil !== undefined
							? {
									kind: "settled",
									key: marker,
									end: {
										stop: pendingHold !== undefined ? "interrupted" : "cooldown",
										pendingHold,
										until: throttledUntil,
									},
								}
							: undefined,
					);
					if (pendingHold !== undefined) await settleDraftHold(tx, grant, pendingHold);
					return { job: grant.job, receipt: stored ? receipt : undefined, changes };
				},
				({ job, receipt }) => {
					if (receipt) batches.store(marker, job, receipt);
					else batches.retire(marker, "failed");
				},
			);
			if (!result) return;
			await claims.settle(marker);
			return result.changes;
		},
		async stopTransfer(
			key: CopyKey,
			marker: Attempt | undefined,
			end: StopFileJob,
			refundRetry: boolean,
		) {
			const result = await update(
				async (tx) => {
					const time = now();
					const grant = marker && (await draftUploadOwner(tx, owner, marker));
					if (marker) {
						if (!grant) return;
						const outcome = end.unsent
							? "unsent"
							: end.outcome === "rejected"
								? "rejected"
								: end.outcome === "unusable"
									? "unusable"
									: "unknown";
						if (
							!(await endDraftUpload(tx, owner, marker, outcome, time, {
								windowStart: end.windowStart,
								chargeUnsent: !refundRetry,
							}))
						)
							return;
					}
					if (!marker || end.unsent) {
						if (!(await stopDraftUpload(tx, owner, key, time))) return;
					}
					const changes = await reconcileDraftDispatch(tx, owner, time, {
						kind: "settled",
						key,
						end,
					});
					if (grant && end.pendingHold !== undefined)
						await settleDraftHold(tx, grant, end.pendingHold);
					return { changes };
				},
				() => batches.retire(key, "failed"),
			);
			if (!result) return;
			await claims.settle(key);
			return result.changes;
		},
		/** Call only after dropping the captured key. Active grants retain the place. */
		release(job: string) {
			return db.use(async (connection) => {
				const released = await connection.transaction((tx) => releaseDraftMember(tx, owner, job), {
					behavior: "immediate",
				});
				if (released) batches.release(job);
				return released;
			});
		},
	};
}
