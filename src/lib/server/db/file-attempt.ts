import { sql } from "drizzle-orm";
import { sentAttemptLimit } from "../../shared/activity/activity";
import { localReferenceCap } from "../../shared/image-studio/references";
import type { CopyAssignment } from "../../shared/jobs/history";
import type { ProviderId } from "../../shared/providers/connections";
import type { Rejection } from "../providers/image-job";
import { pendingTaskChecks } from "../services/jobs/live-submissions";
import { permitsFileHandoff, uncertainSpanMs } from "./draft-copy";
import { assignedFiles } from "./draft-history";
import { type DraftCancellation, recoverDraftDispatches } from "./draft-recovery";
import { retryTaskHolds } from "./draft-send";
import { extensionMarker } from "./extension-trial";
import { type FileOperation, validFilePositions } from "./file-positions";
import { markUncertainOverlap } from "./image-batch-store";
import type { ImageJob } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { pendingHold, recordUploadHold } from "./provider-gate";
import { originalWorkEnabled } from "./set-retry";

export type FilePhase =
	| "waiting"
	| "claimed"
	| "uploading"
	| "uploaded"
	| "editing"
	| "unsent"
	| "upload-unknown"
	| "stored"
	| "upload-rejected"
	| "edit-unknown"
	| "edit-recorded";
/** One file slot's upload: unsent, in flight, in backoff, or how its receipt ended. */
export type SlotOutcome =
	"unsent" | "uploading" | "retrying" | "stored" | "unusable" | "unknown" | "rejected";
/** Why a file job stopped before its edit, when no slot outcome says it. */
export type FileStop =
	| "continuation-refused"
	| "continuation-unconfirmed"
	| "stage-changed"
	| "duplicate"
	| "expired-link"
	| "cooldown"
	| "interrupted"
	| "key-changed"
	| "cancelled"
	| "destination"
	| "unusable";

type Tx = Pick<InstallationTransaction, "get" | "run" | "all">;
const live = (id: string, owner: string) =>
	sql`id=${id} AND file_owner=${owner} AND state='submitting'`;

export type FileLineJob = Pick<ImageJob, "id" | "provider" | "model" | "operation"> & {
	contract?: string | null;
};
export type PreGrantStop = Extract<FileStop, "cancelled" | "key-changed" | "interrupted">;
type StoppedLineJob = { job: FileLineJob; positions: number[] };

export const waitingFileJob = (owner: string) =>
	sql`file_dispatch_place=1 AND file_owner=${owner} AND state='submitting' AND file_phase='waiting'`;

export async function stopWaitingFileJob(
	tx: Pick<Tx, "get" | "all">,
	id: string,
	owner: string,
	stop: PreGrantStop,
	now: number,
): Promise<StoppedLineJob | undefined> {
	const job = await tx.get<FileLineJob>(sql`UPDATE image_job
		SET state='rejected', file_phase='unsent', file_stop=${stop},
			updated_at=${now}, phase_changed_at=${now}, submission_recorded_at=${now}
		WHERE id=${id} AND ${waitingFileJob(owner)} AND dispatch_started_at IS NULL
		RETURNING id,provider,model,operation`);
	if (!job) return;
	const slots = await tx.all<{ position: number }>(sql`
		SELECT position FROM file_slot WHERE job_id=${id} ORDER BY position`);
	return { job, positions: slots.map(({ position }) => position) };
}

/**
 * In the claim transaction: one unsent row per file slot, and the reference count.
 * Check the stored operation before widening the position range.
 */
export async function claimFileSlots(
	tx: Tx,
	id: string,
	positions: readonly number[],
	references: number,
	localLimit = localReferenceCap,
) {
	const job = await tx.get<FileOperation>(
		sql`SELECT provider,model,operation,contract FROM image_job WHERE id=${id} AND NOT ${extensionMarker}`,
	);
	if (
		!positions.length ||
		positions.length > localLimit ||
		!job ||
		!validFilePositions(job, references, positions.length) ||
		positions.some(
			(p, i) => !Number.isInteger(p) || p < 1 || p > references || p <= positions[i - 1],
		)
	)
		throw new Error("Invalid file slots.");
	for (const position of positions)
		await tx.run(
			sql`INSERT INTO file_slot(job_id,position,outcome) VALUES(${id},${position},'unsent')`,
		);
	await tx.run(sql`UPDATE image_job SET file_references=${references} WHERE id=${id}`);
}

export type FileSlotRow = {
	assignment?: CopyAssignment;
	job_id: string;
	position: number;
	outcome: SlotOutcome;
	attempts: number;
	uncertain: number;
};

/** The file jobs' slots in the caller's read, a bounded number of ids per statement. */
export async function readFileSlots(tx: Pick<Tx, "all">, jobs: readonly ImageJob[]) {
	const ids = jobs.flatMap((job) => (job.file_phase ? [job.id] : []));
	const rows: FileSlotRow[] = ids.length ? await assignedFiles(tx, ids) : [];
	for (let offset = 0; offset < ids.length; offset += 500) {
		const batch = sql.join(
			ids.slice(offset, offset + 500).map((id) => sql`${id}`),
			sql`,`,
		);
		rows.push(
			...(await tx.all<FileSlotRow>(
				sql`SELECT job_id, position, outcome, attempts, uncertain FROM file_slot WHERE job_id IN (${batch}) AND NOT EXISTS (SELECT 1 FROM draft_member m WHERE m.job_id=file_slot.job_id) ORDER BY job_id, position`,
			)),
		);
	}
	return rows;
}

/**
 * At an upload's send boundary: the job moves to `uploading` and this slot from `unsent` or
 * `retrying` to `uploading`, counting one more sent attempt, in the caller's transaction. Every
 * earlier file slot must be stored, and a slot never starts a seventh attempt.
 */
export async function startFileUpload(
	tx: Tx,
	id: string,
	owner: string,
	position: number,
	time: number,
) {
	return moveUpload(tx, id, owner, position, time, "uploading");
}

/** Start the active slot or mark a DNS backoff that never reached the send boundary. */
async function moveUpload(
	tx: Tx,
	id: string,
	owner: string,
	position: number,
	time: number,
	outcome: "uploading" | "retrying",
) {
	// Only the first file starts the upload phase; a later one continues it, and a retry
	// continues its own.
	const started = await tx.get(sql`UPDATE image_job SET file_phase='uploading',updated_at=${time},
		phase_changed_at=CASE WHEN file_phase='claimed' THEN ${time} ELSE phase_changed_at END
		WHERE ${live(id, owner)} AND ${originalWorkEnabled} AND NOT ${extensionMarker} AND (
			(file_phase IN ('claimed','uploaded') AND EXISTS(SELECT 1 FROM file_slot
				WHERE job_id=${id} AND position=${position} AND outcome='unsent'))
			OR (file_phase='uploading' AND EXISTS(SELECT 1 FROM file_slot
				WHERE job_id=${id} AND position=${position} AND outcome='retrying' AND attempts<${sentAttemptLimit})))
		AND NOT EXISTS(SELECT 1 FROM file_slot WHERE job_id=${id} AND position<${position} AND outcome<>'stored')
		RETURNING id`);
	if (!started) return false;
	await tx.run(
		sql`UPDATE file_slot SET outcome=${outcome},attempts=attempts+${Number(outcome === "uploading")} WHERE job_id=${id} AND position=${position}`,
	);
	return true;
}

/**
 * Undo a marker whose POST was positively never handed to transport. A slot with an earlier
 * sent or corrected attempt returns to `retrying` and the job stays uploading.
 */
export async function undoFileUpload(
	tx: Tx,
	id: string,
	owner: string,
	position: number,
	time: number,
) {
	const slot = await tx.get<{ attempts: number }>(sql`UPDATE file_slot
		SET attempts=attempts-1,outcome=CASE WHEN attempts>1 OR uncertain>0 THEN 'retrying' ELSE 'unsent' END
		WHERE job_id=${id} AND position=${position} AND outcome='uploading' AND attempts>0
		AND EXISTS(SELECT 1 FROM image_job WHERE ${live(id, owner)} AND file_phase='uploading' AND updated_at=${time})
		RETURNING attempts`);
	if (!slot) throw new Error("File dispatch marker changed.");
	const retrying = await tx.get(
		sql`SELECT 1 FROM file_slot WHERE job_id=${id} AND position=${position} AND outcome='retrying'`,
	);
	if (retrying) return;
	await tx.run(sql`UPDATE image_job SET file_phase=CASE WHEN EXISTS(
			SELECT 1 FROM file_slot WHERE job_id=${id} AND outcome='stored') THEN 'uploaded' ELSE 'claimed' END,
		phase_changed_at=CASE WHEN EXISTS(SELECT 1 FROM file_slot WHERE job_id=${id} AND outcome='stored')
			THEN phase_changed_at END
		WHERE ${live(id, owner)} AND file_phase='uploading' AND updated_at=${time}`);
}

/**
 * Widen the job's uncertain window for an attempt that started at `start` and ended at `end`,
 * and withhold every wallet comparison whose interval is open now.
 */
async function widenUncertain(tx: Tx, id: string, start: number, end: number) {
	await tx.run(sql`UPDATE image_job SET uncertain_from=MIN(COALESCE(uncertain_from,${start}),${start}),
		uncertain_until=MAX(COALESCE(uncertain_until,0),${end + uncertainSpanMs}) WHERE id=${id}`);
	await markUncertainOverlap(tx, id, end);
}

/** A proven-unsent attempt: uncount it and return its Poyo.ai window start. */
async function correctUnsent(tx: Tx, id: string, position: number, windowStart?: number | null) {
	await tx.run(
		sql`UPDATE file_slot SET attempts=attempts-1 WHERE job_id=${id} AND position=${position} AND attempts>uncertain`,
	);
	if (windowStart != null)
		await tx.run(sql`DELETE FROM poyo_upload_start WHERE rowid=${windowStart}`);
}

/** How an attempt ended without a receipt, for the slot's counts. */
export type FailedAttempt = {
	/** False only when the transport proved no request byte left. */
	uncertain: boolean;
	start: number;
	end: number;
	/** The attempt's Poyo.ai window start, returned with a proven-unsent correction. */
	windowStart?: number | null;
};

/** At the edit's send boundary: every file slot holds a usable stored receipt. */
export async function startFileEdit(tx: Tx, id: string, owner: string, time: number) {
	if (!(await permitsFileHandoff(tx, id, 0))) return false;
	return !!(await tx.get(sql`UPDATE image_job SET file_phase='editing',updated_at=${time}
		WHERE ${live(id, owner)} AND file_phase='uploaded'
		AND EXISTS(SELECT 1 FROM file_slot WHERE job_id=${id})
		AND NOT EXISTS(SELECT 1 FROM file_slot WHERE job_id=${id} AND outcome<>'stored') RETURNING id`));
}

export async function undoFileEdit(tx: Tx, id: string, owner: string, time: number) {
	const restored = await tx.get(sql`UPDATE image_job SET file_phase='uploaded'
		WHERE ${live(id, owner)} AND file_phase='editing' AND updated_at=${time} RETURNING id`);
	if (!restored) throw new Error("File dispatch marker changed.");
}

export type StopFileJob = {
	/** How the attempt in flight ended, when the job stops during its upload. */
	outcome?: Exclude<SlotOutcome, "unsent" | "uploading" | "retrying">;
	/** The final attempt was proven unsent: it is uncounted and its window start returned. */
	unsent?: boolean;
	windowStart?: number | null;
	/** When the attempt in flight started, for the job's uncertain window. */
	attemptStart?: number;
	stop?: FileStop;
	slot?: number | null;
	other?: number | null;
	rejection?: Rejection | null;
	/** A provider cooldown's end. */
	until?: number | null;
	/** Original deadline when the provider gate could not be written. */
	pendingHold?: number;
};

type DispatchInProgress = {
	id: string;
	file_owner: string;
	file_phase: "claimed" | "uploading" | "uploaded" | "editing";
};

const inProgress = sql`state='submitting' AND task_id IS NULL
	AND file_phase IN ('claimed','uploading','uploaded','editing')`;

/** Settle from the durable send markers. No recovery path sends. */
async function recoverFileDispatch(tx: Tx, prior: DispatchInProgress, now: number) {
	const where = sql`id=${prior.id} AND file_owner=${prior.file_owner} AND file_phase=${prior.file_phase} AND state='submitting' AND task_id IS NULL`;
	if (prior.file_phase === "uploading") {
		// An attempt left in flight counts as uncertain; one in backoff follows the
		// one terminal rule. The recovery time stands in for the attempt's end.
		const backoff = await tx.get(
			sql`SELECT 1 FROM file_slot WHERE job_id=${prior.id} AND outcome='retrying'`,
		);
		const flight = await tx.get(sql`UPDATE file_slot
			SET attempts=MAX(attempts,uncertain+1),uncertain=uncertain+1
			WHERE job_id=${prior.id} AND outcome='uploading' RETURNING position`);
		// An attempt in flight, or a marker with no slot in backoff, is uncertain. A
		// clock stepped back never puts the window's start after now.
		if (flight || !backoff) {
			await tx.run(sql`UPDATE image_job SET
				uncertain_from=MIN(COALESCE(uncertain_from,updated_at,${now}),COALESCE(updated_at,${now}),${now}),
				uncertain_until=MAX(COALESCE(uncertain_until,0),${now + uncertainSpanMs}) WHERE ${where}`);
			await markUncertainOverlap(tx, prior.id, now);
		}
		await tx.run(sql`UPDATE file_slot
			SET outcome=CASE WHEN uncertain>0 THEN 'unknown' ELSE 'unsent' END
			WHERE job_id=${prior.id} AND outcome IN ('uploading','retrying')`);
		// Without a slot in backoff, the job's own marker is the only evidence: unknown.
		const unknown =
			(!flight && !backoff) ||
			(await tx.get(sql`SELECT 1 FROM file_slot WHERE job_id=${prior.id} AND outcome='unknown'`));
		if (!unknown) {
			const stored = await tx.get(
				sql`SELECT 1 FROM file_slot WHERE job_id=${prior.id} AND outcome='stored'`,
			);
			await tx.run(sql`UPDATE image_job SET file_phase=${stored ? "stored" : "unsent"},
				state='rejected',updated_at=${now},phase_changed_at=${now},wallet_open=0,file_stop='interrupted',
				file_stop_slot=(SELECT MIN(position) FROM file_slot WHERE job_id=${prior.id} AND outcome='unsent')
				WHERE ${where}`);
			return;
		}
	}
	if (prior.file_phase === "uploading" || prior.file_phase === "editing") {
		const to = prior.file_phase === "uploading" ? "upload-unknown" : "edit-unknown";
		await tx.run(
			// An uncertain upload's wallet closes with no after-read; an edit in flight
			// keeps the indefinite rule.
			sql`UPDATE image_job SET file_phase=${to},state='unknown',updated_at=${now},phase_changed_at=${now},
				wallet_open=CASE WHEN ${to === "upload-unknown"} THEN 0 ELSE wallet_open END WHERE ${where}`,
		);
		return;
	}
	await tx.run(sql`UPDATE image_job SET file_phase=${prior.file_phase === "uploaded" ? "stored" : "unsent"},
		state='rejected',updated_at=${now},phase_changed_at=${now},wallet_open=0,file_stop='interrupted',
		file_stop_slot=(SELECT MIN(position) FROM file_slot WHERE job_id=${prior.id} AND outcome='unsent')
		WHERE ${where}`);
}

// A failed write rolls back both the place release and the deadline transfer.
async function restoreHold(tx: Tx, id: string, owner: string, now: number) {
	const held = await tx.get<{ provider: ProviderId; retry_at: number }>(
		sql`SELECT provider,retry_at FROM image_job WHERE id=${id} AND file_owner=${owner} AND ${pendingHold}`,
	);
	if (!held) return;
	if (held.retry_at > now) await recordUploadHold(tx, held.provider, held.retry_at);
	await tx.run(sql`UPDATE image_job SET retry_at=NULL,file_dispatch_place=0 WHERE id=${id}`);
}

export function fileAttemptStore(installation: Installation, owner: string) {
	const { use } = installation;
	// Retry a previous runtime's holds and any pending draft holds independently. A failed gate write must
	// keep only that provider fenced, including after a second restart.
	async function restoreHolds(now: number) {
		const rows = await use((db) =>
			db.all<{ id: string; provider: ProviderId; file_owner: string }>(
				sql`SELECT id,provider,file_owner FROM image_job WHERE ${pendingHold}
					AND (file_owner<>${owner} OR EXISTS(SELECT 1 FROM draft_member WHERE job_id=image_job.id))`,
			),
		);
		const blocked = new Set<ProviderId>();
		for (const row of rows) {
			try {
				await use((db) =>
					db.transaction((tx) => restoreHold(tx, row.id, row.file_owner, now), {
						behavior: "immediate",
					}),
				);
			} catch {
				blocked.add(row.provider);
			}
		}
		return blocked;
	}

	return {
		restoreHolds,
		/** Do not start a wallet or destination lookup on a withdrawn file claim. */
		canPrepare(id: string, sharedCopy = false) {
			// A stopped member can still own an upload needed by another member.
			const claim = sharedCopy ? sql`id=${id} AND file_owner=${owner}` : live(id, owner);
			return use((db) =>
				db.get(sql`SELECT 1 FROM image_job WHERE ${claim} AND ${originalWorkEnabled}`),
			);
		},
		/** A DNS failure scheduled a retry before any POST or upload-window reservation. */
		dnsBackoff(id: string, position: number, time: number) {
			return use((db) =>
				db.transaction((tx) => moveUpload(tx, id, owner, position, time, "retrying"), {
					behavior: "immediate",
				}),
			);
		},
		/**
		 * An attempt failed and another will follow: the slot waits in `retrying`. An uncertain
		 * attempt counts toward `uncertain`; a proven-unsent one is uncounted and its Poyo.ai
		 * window start returned, fenced by this runtime's nonce, in one transaction.
		 */
		retrying(id: string, position: number, attempt: FailedAttempt) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const job = await tx.get(sql`SELECT 1 FROM image_job
							WHERE ${live(id, owner)} AND file_phase='uploading'`);
						if (!job) return false;
						const slot = await tx.get(sql`UPDATE file_slot SET outcome='retrying',
							uncertain=uncertain+${attempt.uncertain ? 1 : 0}
							WHERE job_id=${id} AND position=${position} AND outcome='uploading' RETURNING position`);
						if (!slot) return false;
						if (attempt.uncertain) await widenUncertain(tx, id, attempt.start, attempt.end);
						else await correctUnsent(tx, id, position, attempt.windowStart);
						return true;
					},
					{ behavior: "immediate" },
				),
			);
		},
		/** A usable receipt: the slot is stored and the job may start its next send. */
		stored(id: string, position: number, now: number) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const job =
							// The last receipt starts the submission phase.
							await tx.get(sql`UPDATE image_job SET file_phase='uploaded',updated_at=${now},
							phase_changed_at=CASE WHEN EXISTS(SELECT 1 FROM file_slot WHERE job_id=${id}
								AND outcome='unsent') THEN phase_changed_at ELSE ${now} END
							WHERE ${live(id, owner)} AND file_phase='uploading' RETURNING id`);
						if (!job) return false;
						const slot = await tx.get(sql`UPDATE file_slot SET outcome='stored'
							WHERE job_id=${id} AND position=${position} AND outcome='uploading' RETURNING position`);
						if (!slot) throw new Error("File slot changed.");
						return true;
					},
					{ behavior: "immediate" },
				),
			);
		},
		/**
		 * End the job before its edit. Only a settled, certain upload can take a
		 * bounded after-read. Local hold recovery no longer has the provider key.
		 */
		stop(id: string, end: StopFileJob, now: number) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const job = await tx.get<{ file_phase: FilePhase }>(sql`SELECT file_phase FROM image_job
							WHERE ${live(id, owner)} AND file_phase IN ('claimed','uploading','uploaded')`);
						if (!job) return undefined;
						if (job.file_phase === "uploading") {
							const flight = await tx.get<{ position: number; outcome: SlotOutcome }>(
								sql`SELECT position,outcome FROM file_slot WHERE job_id=${id} AND outcome IN ('uploading','retrying')`,
							);
							if (flight?.outcome === "uploading") {
								if (!end.outcome) throw new Error("An upload in flight needs its outcome.");
								if (end.outcome !== "unknown")
									await tx.run(sql`UPDATE file_slot SET outcome=${end.outcome}
										WHERE job_id=${id} AND position=${flight.position}`);
								else if (end.unsent) await correctUnsent(tx, id, flight.position, end.windowStart);
								else {
									await tx.run(sql`UPDATE file_slot
										SET attempts=MAX(attempts,uncertain+1),uncertain=uncertain+1
										WHERE job_id=${id} AND position=${flight.position}`);
									await widenUncertain(tx, id, end.attemptStart ?? now, now);
								}
							}
							// The one terminal rule: no receipt, storage or rejection ended the slot.
							await tx.run(sql`UPDATE file_slot
								SET outcome=CASE WHEN uncertain>0 THEN 'unknown' ELSE 'unsent' END
								WHERE job_id=${id} AND outcome IN ('uploading','retrying')`);
						}
						const counts = await tx.get<{
							posts: number;
							unknown: number;
							uncertain: number;
						}>(sql`SELECT
							TOTAL(outcome<>'unsent') AS posts, TOTAL(outcome='unknown') AS unknown,
							TOTAL(uncertain) AS uncertain FROM file_slot WHERE job_id=${id}`);
						const posts = counts?.posts ?? 0;
						const unknown = (counts?.unknown ?? 0) > 0;
						// An uncertain upload withholds the job's own comparison: no after-read.
						const uncertain = (counts?.uncertain ?? 0) > 0;
						const rejected = job.file_phase === "uploading" && end.outcome === "rejected";
						const phase: FilePhase = !posts
							? "unsent"
							: unknown
								? "upload-unknown"
								: rejected
									? "upload-rejected"
									: "stored";
						const afterRead = posts > 0 && !unknown && !uncertain && end.pendingHold === undefined;
						// "Was not sent" never describes a slot that ends unknown, as in recover().
						const unsentStop =
							unknown && (end.stop === "destination" || end.stop === "interrupted");
						const stop = unsentStop ? null : (end.stop ?? null);
						const slot = unsentStop ? null : (end.slot ?? null);
						return tx.get<ImageJob>(sql`UPDATE image_job SET file_phase=${phase},
							state=${unknown ? "unknown" : "rejected"},rejection=${end.rejection ?? null},
							file_stop=${stop},file_stop_slot=${slot},file_other_slot=${end.other ?? null},
							retry_at=${end.pendingHold ?? end.until ?? null},updated_at=${now},phase_changed_at=${now},submission_recorded_at=${now},
							wallet_open=CASE WHEN ${afterRead} THEN wallet_open ELSE 0 END,
							wallet_finish_by=CASE WHEN ${afterRead} AND wallet_open=1 THEN ${now + 10_000} END
							WHERE id=${id} RETURNING *`);
					},
					{ behavior: "immediate" },
				),
			);
		},
		/** Settle a local dispatch whose runner threw, fenced by its runtime owner. */
		recoverDispatch(id: string, failedAt: number, now = failedAt) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const prior =
							await tx.get<DispatchInProgress>(sql`SELECT id,file_owner,file_phase FROM image_job
							WHERE id=${id} AND file_owner=${owner} AND ${inProgress}`);
						if (prior) await recoverFileDispatch(tx, prior, failedAt);
						else await restoreHold(tx, id, owner, now);
					},
					{ behavior: "immediate" },
				),
			);
		},

		/**
		 * A fresh runtime settles every earlier runtime's file job from its slots: an upload
		 * in flight is unknown, a restart between sends is interrupted, an edit in flight is
		 * unknown. Recovery never sends.
		 */
		async recover(now: number, onCancelled?: (copy: DraftCancellation) => void) {
			await restoreHolds(now);
			await retryTaskHolds(installation, now);
			const { stopped, cancelled } = await use((db) =>
				db.transaction(
					async (tx) => {
						const cancelled = await recoverDraftDispatches(
							tx,
							owner,
							now,
							pendingTaskChecks(installation.id),
						);
						const pending = await tx.all<
							| DispatchInProgress
							| (Omit<DispatchInProgress, "file_phase"> & { file_phase: "waiting" })
						>(sql`SELECT id,file_owner,file_phase FROM image_job
							WHERE file_owner<>${owner} AND state='submitting' AND task_id IS NULL
								AND file_phase IN ('waiting','claimed','uploading','uploaded','editing')`);
						const stopped: StoppedLineJob[] = [];
						for (const prior of pending) {
							if (prior.file_phase === "waiting") {
								const outcome = await stopWaitingFileJob(
									tx,
									prior.id,
									prior.file_owner,
									"interrupted",
									now,
								);
								if (outcome) stopped.push(outcome);
							} else {
								await recoverFileDispatch(tx, prior, now);
							}
						}
						await tx.run(
							sql`UPDATE image_job SET wallet_open=0 WHERE file_owner<>${owner} AND state='rejected' AND wallet_open=1`,
						);
						await tx.run(sql`UPDATE image_job SET file_dispatch_place=0
							WHERE file_owner<>${owner} AND file_dispatch_place=1 AND state<>'submitting' AND NOT (${pendingHold})`);
						return { stopped, cancelled };
					},
					{ behavior: "immediate" },
				),
			);
			for (const copy of cancelled) onCancelled?.(copy);
			return stopped;
		},
	};
}
