import { sql } from "drizzle-orm";
import { localReferenceCap, maxReferenceSlots } from "../../shared/image-studio/references";
import type { Rejection } from "../providers/image-job";
import { markUncertainOverlap } from "./image-batch-store";
import type { ImageJob } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";

export type FilePhase =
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
	| "unsent"
	| "uploading"
	| "retrying"
	| "stored"
	| "unusable"
	| "unknown"
	| "rejected";
/** An uncertain attempt widens the job's uncertain window to 10 minutes past its end. */
const uncertainSpanMs = 10 * 60_000;
/** Why a file job stopped before its edit, when no slot outcome says it. */
export type FileStop =
	| "stage-changed"
	| "duplicate"
	| "expired-link"
	| "cooldown"
	| "interrupted"
	| "destination"
	| "unusable";

type Tx = Pick<InstallationTransaction, "get" | "run" | "all">;
const live = (id: string, owner: string) =>
	sql`id=${id} AND file_owner=${owner} AND state='submitting'`;

/**
 * In the claim transaction: one unsent row per file slot, and the reference count. A job holds at
 * most `maxReferenceSlots` positions, at most the provider's local-file limit of them files.
 */
export async function claimFileSlots(
	tx: Tx,
	id: string,
	positions: readonly number[],
	references: number,
	localLimit = localReferenceCap,
) {
	if (
		!positions.length ||
		positions.length > localLimit ||
		references > maxReferenceSlots ||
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

export type FileSlotRow = { job_id: string; position: number; outcome: SlotOutcome };

/** The file jobs' slots in the caller's read, a bounded number of ids per statement. */
export async function readFileSlots(tx: Pick<Tx, "all">, jobs: readonly ImageJob[]) {
	const ids = jobs.flatMap((job) => (job.file_phase ? [job.id] : []));
	const rows: FileSlotRow[] = [];
	for (let offset = 0; offset < ids.length; offset += 500) {
		const batch = sql.join(
			ids.slice(offset, offset + 500).map((id) => sql`${id}`),
			sql`,`,
		);
		rows.push(
			...(await tx.all<FileSlotRow>(
				sql`SELECT job_id, position, outcome FROM file_slot WHERE job_id IN (${batch}) ORDER BY job_id, position`,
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
	// Only the first file starts the upload phase; a later one continues it, and a retry
	// continues its own.
	const started = await tx.get(sql`UPDATE image_job SET file_phase='uploading',updated_at=${time},
		phase_changed_at=CASE WHEN file_phase='claimed' THEN ${time} ELSE phase_changed_at END
		WHERE ${live(id, owner)} AND (
			(file_phase IN ('claimed','uploaded') AND EXISTS(SELECT 1 FROM file_slot
				WHERE job_id=${id} AND position=${position} AND outcome='unsent'))
			OR (file_phase='uploading' AND EXISTS(SELECT 1 FROM file_slot
				WHERE job_id=${id} AND position=${position} AND outcome='retrying' AND attempts<6)))
		AND NOT EXISTS(SELECT 1 FROM file_slot WHERE job_id=${id} AND position<${position} AND outcome<>'stored')
		RETURNING id`);
	if (!started) return false;
	await tx.run(
		sql`UPDATE file_slot SET outcome='uploading',attempts=attempts+1 WHERE job_id=${id} AND position=${position}`,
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
};

export function fileAttemptStore({ use }: Installation, owner: string) {
	return {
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
		 * End the job before its edit. With no POST the wallet closes uncompared; an
		 * unknown upload keeps it open with no after-read; otherwise the dispatcher may
		 * take one bounded after-read.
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
						const afterRead = posts > 0 && !unknown && !uncertain;
						// "Was not sent" never describes a slot that ends unknown, as in recover().
						const unsentStop =
							unknown && (end.stop === "destination" || end.stop === "interrupted");
						const stop = unsentStop ? null : (end.stop ?? null);
						const slot = unsentStop ? null : (end.slot ?? null);
						return tx.get<ImageJob>(sql`UPDATE image_job SET file_phase=${phase},
							state=${unknown ? "unknown" : "rejected"},rejection=${end.rejection ?? null},
							file_stop=${stop},file_stop_slot=${slot},file_other_slot=${end.other ?? null},
							retry_at=${end.until ?? null},updated_at=${now},phase_changed_at=${now},submission_recorded_at=${now},
							wallet_open=CASE WHEN ${posts > 0 && !uncertain} THEN wallet_open ELSE 0 END,
							wallet_finish_by=CASE WHEN ${afterRead} AND wallet_open=1 THEN ${now + 10_000} END
							WHERE id=${id} RETURNING *`);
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
		recover(now: number) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const pending = await tx.all<{
							id: string;
							file_owner: string;
							file_phase: "claimed" | "uploading" | "uploaded" | "editing";
						}>(sql`SELECT id,file_owner,file_phase FROM image_job
							WHERE file_owner<>${owner} AND state='submitting' AND task_id IS NULL AND file_phase IN ('claimed','uploading','uploaded','editing')`);
						for (const prior of pending) {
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
									(await tx.get(
										sql`SELECT 1 FROM file_slot WHERE job_id=${prior.id} AND outcome='unknown'`,
									));
								if (!unknown) {
									const stored = await tx.get(
										sql`SELECT 1 FROM file_slot WHERE job_id=${prior.id} AND outcome='stored'`,
									);
									await tx.run(sql`UPDATE image_job SET file_phase=${stored ? "stored" : "unsent"},
										state='rejected',updated_at=${now},phase_changed_at=${now},wallet_open=0,file_stop='interrupted',
										file_stop_slot=(SELECT MIN(position) FROM file_slot WHERE job_id=${prior.id} AND outcome='unsent')
										WHERE ${where}`);
									continue;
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
								continue;
							}
							await tx.run(sql`UPDATE image_job SET file_phase=${prior.file_phase === "claimed" ? "unsent" : "stored"},
								state='rejected',updated_at=${now},phase_changed_at=${now},wallet_open=0,file_stop='interrupted',
								file_stop_slot=(SELECT MIN(position) FROM file_slot WHERE job_id=${prior.id} AND outcome='unsent')
								WHERE ${where}`);
						}
						await tx.run(
							sql`UPDATE image_job SET wallet_open=0 WHERE file_owner<>${owner} AND state='rejected' AND wallet_open=1`,
						);
					},
					{ behavior: "immediate" },
				),
			);
		},
	};
}
