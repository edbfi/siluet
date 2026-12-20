import { sql } from "drizzle-orm";
import type { TaskObservation } from "../providers/image-job";
import { observedHappyWanPair } from "../providers/toapis/video/happywan-pair";
import { resultExpiresAt } from "../services/jobs/result-window";
import { isActive } from "../services/jobs/state";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";

type Candidate = NonNullable<ReturnType<typeof observedHappyWanPair>>[number];

function intent(candidate: Candidate | undefined, expired: boolean) {
	switch (candidate?.state) {
		case "available":
			return expired
				? { outcome: "failed", hold: "failed", reason: "expired" }
				: { outcome: "pending", hold: null, reason: undefined };
		case "missing":
			return { outcome: "missing", hold: "failed", reason: "not-returned" };
		case "invalid":
			return { outcome: "failed", hold: "failed", reason: "invalid-link" };
		default:
			return {
				outcome: "unsupported",
				hold: "unsupported",
				reason: candidate ? "container" : "result",
			};
	}
}

// Only the first completed transition may create either position. A missing
// flag on an already completed job is not permission to rebuild its members.
export async function freshPairCompletion(tx: InstallationTransaction, job: ImageJob) {
	if (job.completion_seen || !isActive(job)) return false;
	return !(await tx.get(sql`SELECT 1 FROM gallery_pair_member WHERE job_id=${job.id}
		UNION ALL SELECT 1 FROM gallery_staging WHERE job_id=${job.id} LIMIT 1`));
}

// First completion bounds both files, even if only the frame is available.
// Later Refresh can shorten the Save deadline only with a supported clip.
// This never changes the separate authenticated Jobs link window.
export function pairExpiry(job: ImageJob, reply: TaskObservation, first: boolean) {
	if (!job.task_id || reply.kind !== "observed" || reply.expiresAt === null) return job.expires_at;
	const clip = observedHappyWanPair(reply, job.task_id)?.[0];
	if (!first && clip?.state !== "available") return job.expires_at;
	// A later provider timestamp cannot restore trust in a damaged stored deadline.
	if (job.expires_at !== null && (!Number.isSafeInteger(job.expires_at) || job.expires_at < 0))
		return job.expires_at;
	const earlier = Math.min(job.expires_at ?? Infinity, reply.expiresAt);
	return first
		? earlier
		: sql`CASE WHEN EXISTS (SELECT 1 FROM gallery_pair_member
		WHERE job_id=image_job.id AND due IS NOT NULL AND hold IS NULL) THEN ${earlier} ELSE expires_at END`;
}

// Called inside the authenticated status transaction. Jobs may retain
// alternates, but only the original observation can arm a primary.
export async function recordPairIntents(
	tx: InstallationTransaction,
	job: ImageJob,
	reply: TaskObservation,
	now: number,
) {
	if (!job.task_id || reply.kind !== "observed") return;
	const candidates = observedHappyWanPair(reply, job.task_id);
	const retryUntil = resultExpiresAt(job) ?? 0;
	// The global FIFO rank is assigned by insertion order.
	for (const position of [2, 1] as const) {
		const { outcome, hold, reason } = intent(candidates?.[position - 1], retryUntil <= now);
		const inserted =
			await tx.get(sql`INSERT INTO gallery_pair_member(job_id,position,generation,due,outcome,hold,details)
			VALUES (${job.id},${position},1,${hold ? null : now},${outcome},${hold},${reason ? JSON.stringify({ reason }) : null}) RETURNING position`);
		if (!inserted) throw Error("Pair member was not recorded");
		if (
			!hold &&
			!(await tx.get(
				sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${job.id},${position}) RETURNING position`,
			))
		)
			throw Error("Pair staging position was not recorded");
	}
}
