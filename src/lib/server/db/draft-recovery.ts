import { notInArray, sql } from "drizzle-orm";
import { type CopyKey, type DraftCopy, draftAssignments } from "./draft-batch";
import { endDraftUpload, stopDraftUpload } from "./draft-copy";
import { draftReserver } from "./draft-dispatch";
import { finishDraftSend } from "./draft-send";
import type { FileLineJob } from "./file-attempt";
import type { InstallationTransaction } from "./installation";

type Abandoned = { job_id: string; owner: string; handoff_at: number | null };
export type DraftCancellation = { job: FileLineJob; key: Pick<CopyKey, "file" | "copy"> };

/** Settle each numbered copy once, then project its outcome to every pending member.
 * A stopped initiating job can still own a grant. No receipt or dispatch is resumed. */
export async function recoverDraftDispatches(
	tx: InstallationTransaction,
	owner: string,
	now: number,
	pendingChecks: string[] = [],
) {
	// Another handle may still be checking a live acknowledgement before saving its task ID.
	const pending = await tx.all<Abandoned>(sql`SELECT job_id,owner,handoff_at FROM draft_member
		INDEXED BY draft_live WHERE live=1 AND owner<>${owner} AND ${notInArray(sql`job_id`, pendingChecks)}`);
	const copies =
		await tx.all<CopyKey>(sql`UPDATE draft_copy SET outcome='cancelled',settled_at=${now}
		WHERE outcome='reserved'
		AND EXISTS(SELECT 1 FROM draft_member WHERE job_id=draft_copy.reserved_by AND owner<>${owner})
		RETURNING batch_id AS batch,file,copy`);
	// The reserver may already have released its place while another member waited.
	const cancelled: DraftCancellation[] = [];
	for (const key of copies) {
		const job = await draftReserver(tx, key);
		if (job) cancelled.push({ job, key: { file: key.file, copy: key.copy } });
	}
	for (const member of pending) {
		const grants =
			await tx.all<DraftCopy>(sql`SELECT * FROM draft_copy WHERE granted_to=${member.job_id}
			AND outcome IN ('granted','uploading','retrying')`);
		for (const grant of grants) {
			const key = { batch: grant.batch_id, file: grant.file, copy: grant.copy };
			const settled =
				grant.attempt_start === null
					? await stopDraftUpload(tx, member.owner, key, now)
					: await endDraftUpload(
							tx,
							member.owner,
							{ ...key, sequence: grant.sequence, start: grant.attempt_start },
							"unknown",
							now,
						);
			if (!settled) throw new Error("Draft grant changed during recovery.");
		}
	}
	for (const { job_id: job, handoff_at, owner: prior } of pending) {
		const slots = await draftAssignments(tx, job);
		if (!slots.length) {
			await finishDraftSend(tx, prior, job, now);
			continue;
		}
		const sent = handoff_at !== null;
		const unknown = slots.some((s) => s.outcome === "unknown");
		const stored = slots.some((s) => s.outcome === "stored");
		const phase = sent ? "edit-unknown" : unknown ? "upload-unknown" : stored ? "stored" : "unsent";
		await tx.run(sql`UPDATE image_job SET state=${sent || unknown ? "unknown" : "rejected"},
			file_phase=${phase},file_stop=${sent ? null : "interrupted"},updated_at=${now},phase_changed_at=${now},
			wallet_open=0 WHERE id=${job} AND state='submitting' AND task_id IS NULL`);
		// A stopped initiator may still have owned a grant or its closing
		// balance read. Preserve the stop and any acknowledged model work.
		if (!sent)
			await tx.run(sql`UPDATE image_job SET wallet_open=0,wallet_finish_by=NULL
				WHERE id=${job} AND wallet_open=1 AND state IN ('rejected','unknown')`);
		await tx.run(sql`UPDATE draft_member SET live=0 WHERE job_id=${job}`);
	}
	return cancelled;
}
