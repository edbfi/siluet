import { sql } from "drizzle-orm";
import {
	awaitingPrivacyHold,
	pendingTaskChecks,
	releaseTaskCheck,
} from "../services/jobs/live-submissions";
import { activeSeedanceStamp } from "../services/queue/contracts/shared-video-binding";
import { authenticSeedreamClaim } from "../services/queue/contracts/single-claim";
import { isProductionSeedream } from "../services/queue/review-signature";
import { releaseDraftMember } from "./draft-batch";
import { startDraftHandoff } from "./draft-copy";
import type { ImageJob } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { type PairDispatch, pairAllowed } from "./pair-dispatch";
import { reviewSignerIn } from "./review-signature";
import { originalWorkEnabled, trialRow } from "./set-retry";

/** Single jobs share the submit gate. Only a draft member needs a handoff marker.
 * A balance read may have opened its wallet earlier, before the final key and gate checks. */
export async function reserveDraftSend(
	tx: InstallationTransaction,
	job: string,
	now: number,
	pair?: PairDispatch,
) {
	const member = await tx.get<{ owner: string; current: number }>(sql`SELECT m.owner,
		EXISTS(SELECT 1 FROM provider_credential c WHERE c.provider=j.provider AND c.revision=j.revision
			AND c.ciphertext IS NOT NULL) AS current FROM draft_member m JOIN image_job j ON j.id=m.job_id
		WHERE m.job_id=${job}`);
	if (!member) return true;
	// A signed text pair has no file slots. Record its mock handoff without
	// granting the ordinary file dispatcher permission to send a pair.
	if (pair) {
		if (!member.current || !(await pairAllowed(tx, job, pair, pair.started, now))) return false;
		const marked = await tx.get(sql`UPDATE draft_member SET handoff_at=${now}
			WHERE job_id=${job} AND owner=${member.owner} AND live=1 AND handoff_at IS NULL
			AND NOT EXISTS (SELECT 1 FROM draft_slot s WHERE s.batch_id=draft_member.batch_id
				AND s.member=draft_member.position)
			RETURNING job_id`);
		if (!marked) return false;
	} else {
		if (!member.current) {
			// D9 authorizes a single send on the key accepted at claim. The submit
			// gate also verifies that exact key and wire request in this transaction.
			if (!isProductionSeedream(job)) return false;
			const row = await tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${job}`);
			if (!row || !(await authenticSeedreamClaim(row, () => reviewSignerIn(tx)))) return false;
		}
		if (!(await startDraftHandoff(tx, member.owner, job, now))) return false;
	}
	// Only a refusal before transport may withdraw this exact reservation.
	return async (undo: InstallationTransaction) => {
		const cleared = await undo.get(sql`UPDATE draft_member SET handoff_at=NULL
				WHERE job_id=${job} AND owner=${member.owner} AND live=1 AND handoff_at=${now}
				AND EXISTS(SELECT 1 FROM image_job WHERE id=${job} AND file_phase IS NULL
					AND state='submitting' AND task_id IS NULL AND submission_recorded_at IS NULL)
				RETURNING job_id`);
		if (!cleared) throw new Error("Draft handoff changed.");
	};
}

/** A Pro trial has no draft member to show whether its send began. Without a dispatch start
 * nothing was sent. Call this before the general rule marks the job uncertain. */
export async function settleUnsentTrials(tx: InstallationTransaction, now: number, job?: string) {
	if (activeSeedanceStamp === null) return;
	const settled = sql`MAX(created_at,${now})`;
	await tx.run(sql`UPDATE image_job SET state='rejected',skipped='interrupted',submission_recorded_at=${settled},
		updated_at=${settled},phase_changed_at=${settled},wallet_open=0
		WHERE ${job === undefined ? sql`1` : sql`id=${job}`} AND state='submitting' AND dispatch_started_at IS NULL
		AND file_phase IS NULL AND task_id IS NULL AND ${trialRow} AND ${originalWorkEnabled}`);
}

/** After the runner returns, throws, or is abandoned on restart, never resend. The gate
 * marker separates a failed wallet read or shutdown from a possible model submission.
 * Keep a durable acknowledgement, rejection, cooldown or uncertain result intact. */
export async function finishDraftSend(
	tx: InstallationTransaction,
	owner: string,
	job: string,
	now: number,
) {
	const member = await tx.get<{ handoff_at: number | null }>(sql`SELECT handoff_at FROM draft_member
		WHERE job_id=${job} AND owner=${owner} AND live=1`);
	if (!member) {
		await settleUnsentTrials(tx, now, job);
		return false;
	}
	const unsent = member.handoff_at === null;
	await tx.run(sql`UPDATE image_job SET state=${unsent ? "rejected" : "unknown"},
		skipped=${unsent ? "interrupted" : null}, submission_recorded_at=${now},updated_at=${now},
		phase_changed_at=${now},wallet_open=0
		WHERE id=${job} AND file_phase IS NULL AND state='submitting' AND task_id IS NULL`);
	return releaseDraftMember(tx, owner, job);
}

/** Retry only the local privacy decision before ordinary finalization or recovery.
 * Keep the in-memory fence until the transaction commits, even on a silent write failure. */
export async function retryTaskHolds(db: Installation, now: number, deferRelease?: () => void) {
	let saved = true;
	for (const id of pendingTaskChecks(db.id)) {
		try {
			await persistTaskHold(db, now, id, deferRelease);
		} catch {
			// Leave just this job fenced. Later holds and ordinary recovery can still proceed.
			saved = false;
		}
	}
	return saved;
}

export async function persistTaskHold(
	db: Installation,
	now: number,
	id: string,
	deferRelease?: () => void,
) {
	if (!awaitingPrivacyHold(db.id, id)) return;
	await db.use((connection) =>
		connection.transaction(
			async (tx) => {
				await tx.run(sql`UPDATE image_job SET state='unknown',pause_reason='private-task-id',
				read_token=NULL,next_read_at=NULL,submission_recorded_at=${now},updated_at=${now},phase_changed_at=${now}
				WHERE id=${id} AND task_id IS NULL AND dispatch_started_at IS NOT NULL
				AND state IN ('submitting','unknown') AND pause_reason IS NOT 'private-task-id'`);
				if (
					!(await tx.get(sql`SELECT 1 FROM image_job WHERE id=${id} AND task_id IS NULL
				AND state='unknown' AND pause_reason='private-task-id'`))
				)
					throw new Error("Could not save submission privacy hold.");
			},
			{ behavior: "immediate" },
		),
	);
	// A refused slot release must not roll back an already saved privacy decision.
	// At shutdown the next runtime can reclaim the slot. While live keep retrying it.
	const release = db.use((connection) =>
		connection.transaction(
			async (tx) => {
				const member = await tx.get<{ owner: string }>(
					sql`SELECT owner FROM draft_member WHERE job_id=${id} AND live=1`,
				);
				if (member && !(await releaseDraftMember(tx, member.owner, id)))
					throw new Error("Could not release withheld submission.");
			},
			{ behavior: "immediate" },
		),
	);
	await (deferRelease ? release.catch(deferRelease) : release);
	releaseTaskCheck(db.id, id);
}
