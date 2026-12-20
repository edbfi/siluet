import { sql } from "drizzle-orm";
import type { TaskObservation } from "../providers/image-job";
import { pairCompletion } from "../providers/toapis/video/happywan-pair";
import type { statusUpdate } from "../services/jobs/observation";
import { validPairClaim } from "../services/queue/contracts/happywan-pair-claim";
import { type ImageJob, isReadPaused } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import type { resultLinkStore } from "./job-result-links";
import { freshPairCompletion, pairExpiry, recordPairIntents } from "./pair-completion";
import { pairListing } from "./pair-dispatch";
import { nextProviderStart } from "./provider-gate";
import { availableReviewSignerIn } from "./review-signature";

// The signed task and the original listing must still agree at both writes.
// No single-video status or Save permission is granted by this fixture.
async function listed(tx: InstallationTransaction, job: ImageJob, now: number) {
	const signer = await availableReviewSignerIn(tx);
	if (!job.task_id || !signer || !validPairClaim(job, signer)) return null;
	return pairListing(tx, job, now);
}

function unchanged(job: ImageJob) {
	return sql`${sameDelivery(job)} AND state=${job.state} AND pause_reason IS NOT 'private-task-id'
		AND completion_seen=${job.completion_seen} AND billing IS ${job.billing} AND expires_at IS ${job.expires_at}`;
}

export async function reservePairRead(
	tx: InstallationTransaction,
	job: ImageJob,
	token: string,
	now: number,
	hold: number,
	enabled: () => boolean,
) {
	const checkedAt = await listed(tx, job, now);
	if (
		checkedAt === null ||
		(await nextProviderStart(tx, "toapis", "query", now)) > now ||
		!enabled()
	)
		return null;
	// Cancellation may restore only the deadline this reservation replaced.
	const row = await tx.get(sql`UPDATE image_job SET read_token=${token}, next_read_at=${now + hold}
		WHERE ${unchanged(job)} AND next_read_at IS ${job.next_read_at} AND read_token IS ${job.read_token}
		AND COALESCE(next_read_at, created_at + 5000)<=${now} RETURNING id`);
	return row ? checkedAt : null;
}

// A second connection can change the task, key or gate after the reservation commits.
export async function currentPairRead(
	tx: InstallationTransaction,
	job: ImageJob,
	token: string,
	started: number,
) {
	if (
		(await nextProviderStart(tx, "toapis", "query", started)) > started ||
		!(await tx.get(sql`SELECT 1 FROM image_job WHERE read_token=${token} AND ${unchanged(job)}`))
	)
		return null;
	return listed(tx, job, started);
}

// No handoff occurred. Release only this reservation, never a later reader's.
export function cancelPairRead(
	db: Pick<InstallationTransaction, "run">,
	job: ImageJob,
	token: string,
) {
	return db.run(sql`UPDATE image_job SET read_token=NULL,next_read_at=${job.next_read_at}
		WHERE read_token=${token} AND ${unchanged(job)}`);
}

export async function recordPairStatus(
	tx: InstallationTransaction,
	job: ImageJob,
	token: string,
	now: number,
	update: ReturnType<typeof statusUpdate>["update"],
	enabled: () => boolean,
	reply: TaskObservation,
	observedAt: number,
	recordLinks: ReturnType<typeof resultLinkStore>["recordPair"],
) {
	const checkedAt = await listed(tx, job, now);
	if (checkedAt === null || !enabled()) return;
	const completed = update.completedObservation && update.state === "completed";
	if (completed && (!job.task_id || !pairCompletion(reply, job.task_id))) return;
	const first = completed && (await freshPairCompletion(tx, job));
	// A pair deliberately carries no single result URL.
	let note: ImageJob["pause_reason"] =
		update.note === "result-unavailable" || update.note === "unsupported-video-result"
			? null
			: update.note;
	// Status Refresh can update the links and deadline but cannot resume Save.
	if (completed && !first) note = isReadPaused(job.pause_reason) ? job.pause_reason : null;
	const row =
		await tx.get<ImageJob>(sql`UPDATE image_job SET state=${update.state}, pause_reason=${note},
		next_read_at=${update.nextReadAt}, read_token=NULL, read_failures=${update.failures},
		billing=${update.billing && JSON.stringify(update.billing)},
		completion_seen=MAX(completion_seen,${Number(completed)}),
		expires_at=${completed ? pairExpiry(job, reply, first) : job.expires_at},
		phase_changed_at=CASE WHEN state<>${update.state} THEN ${now} ELSE phase_changed_at END,
		updated_at=${now} WHERE read_token=${token} AND ${unchanged(job)} RETURNING *`);
	if (!row) return;
	if (!completed) return { checkedAt, row };
	const armed = first ? await recordPairIntents(tx, row, reply, now) : undefined;
	const expiryChanged = await recordLinks(tx, row, reply, observedAt, first);
	return { checkedAt, row, completion: { armed, due: now, expiryChanged } };
}
