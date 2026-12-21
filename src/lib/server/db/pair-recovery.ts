import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import type { TaskObservation } from "../providers/image-job";
import { observedHappyWanPair } from "../providers/toapis/video/happywan-pair";
import { resultExpiresAt } from "../services/jobs/result-window";
import type { ImageJob } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { firstPairWork, type PairMember, pairOutcome } from "./pair-completion";
import { narrowPairIntent } from "./pair-intent";
import { saveTryLimit } from "./save-retry";

// Take the list before this tracker can make any new completion visible.
// Only a pending transfer (NULL revision) can request a read. Other rows
// bind a future retry to the capture, candidate or rejected file on disk.
// Reauthenticate both members at each write.
export function reopenedPairs(installation: Installation) {
	return installation.use((db) =>
		db.all<{
			job_id: string;
			generation: number;
			cause: PairMember["cause"];
			position: 1 | 2;
			revision: string | null;
		}>(sql`
			SELECT m.job_id,m.position,m.generation,m.cause,CASE
				WHEN m.due IS NOT NULL THEN NULL
				WHEN m.outcome='captured' THEN o.revision
				WHEN m.hold IS NULL THEN c.revision
				ELSE json_extract(m.details,'$.retirement.revision') END AS revision
			FROM gallery_pair_member m
			JOIN image_job j ON j.id=m.job_id AND j.save_hold IS NULL AND (j.save_outcome IS NULL OR CASE WHEN json_valid(j.save_outcome) THEN json_extract(j.save_outcome,'$.pairIntent') IN (1,2) END)
			LEFT JOIN gallery_original o ON o.job_id=m.job_id AND o.position=m.position AND o.candidate=0 AND o.available=1
			LEFT JOIN gallery_original c ON c.job_id=m.job_id AND c.position=m.position AND c.candidate=1 AND c.available=1
			WHERE m.attempt IS NULL AND ((m.cause='completion' AND m.generation=1) OR (m.cause IN ('retry','download-again') AND m.generation>1)) AND (
				m.due IS NOT NULL
				OR (m.outcome='captured' AND m.hold IS NULL AND m.tries < ${saveTryLimit - 1} AND o.classification='pending')
				OR (m.outcome='damaged' AND o.classification='damaged' AND (
					(m.hold IS NULL AND (m.tries=1 OR (m.tries=0 AND m.cause='retry')) AND c.classification='pending'
						AND json_extract(m.details,'$.previousRevision')=o.revision)
					OR (m.hold='failed' AND (m.tries=2 OR (m.tries=1 AND m.cause='retry')) AND json_extract(m.details,'$.retirement.kind')='rejected'
						AND json_extract(m.details,'$.retirement.survivor')=o.revision
						AND json_type(m.details,'$.retirement.revision')='text'
						AND json_type(m.details,'$.retirement.classifiedAt')='integer'
						AND json_type(m.details,'$.retirement.retryDue')='integer')
				))
			)`),
	);
}
export type RecoverySnapshot = NonNullable<Awaited<ReturnType<typeof firstPairWork>>>["members"];
// A shared read can recover a sibling in backoff only if it can still start.
export function recoverablePair(job: ImageJob, members: RecoverySnapshot, now: number) {
	const end = resultExpiresAt(job) ?? 0;
	return members.some(
		({ due, cutoff }) => due !== null && Math.max(now, due) < Math.min(end, cutoff ?? Infinity),
	);
}
export async function recoverySnapshot(
	tx: InstallationTransaction,
	id: string,
	now: number,
	expected?: RecoverySnapshot,
) {
	const work = await firstPairWork(tx, id, now);
	if (
		!work ||
		work.members.some((m) => m.attempt !== null || m.cleanup !== null) ||
		!recoverablePair(work.job, work.members, now)
	)
		return;
	// Publishing an authenticated capture does not change its sibling's transfer.
	if (
		expected &&
		!work.members.every((member, i) => {
			const prior = expected[i];
			return (
				isDeepStrictEqual(member, prior) ||
				(prior?.outcome === "captured" &&
					member.position === prior.position &&
					member.generation === prior.generation &&
					member.cause === prior.cause &&
					member.cutoff === prior.cutoff &&
					member.original === prior.original &&
					member.available === 1 &&
					member.due === null &&
					member.classification !== "pending")
			);
		})
	)
		return;
	return work.members;
}

// Consume one read for all still-pending positions, regardless of slot
// availability. Neither a missing sibling nor a Jobs alternate can join it.
export async function recoverPending(
	tx: InstallationTransaction,
	job: ImageJob,
	members: RecoverySnapshot,
	reply: TaskObservation,
	now: number,
) {
	const candidates = job.task_id ? observedHappyWanPair(reply, job.task_id) : null;
	const end = Math.min(
		resultExpiresAt(job) ?? 0,
		reply.kind === "observed" ? (reply.expiresAt ?? Infinity) : Infinity,
	);
	const armed: {
		position: 1 | 2;
		due: number;
		cutoff: number;
		retry: Pick<PairMember, "tries" | "generation" | "cause"> & {
			rank: number;
			previousRevision?: string;
		};
	}[] = [];
	const cutoffs: Partial<Record<1 | 2, number>> = {};
	for (const { position, generation, cause, due, rank, original, cutoff, tries } of members) {
		if (due === null || rank === null) continue;
		const retryUntil = Math.min(end, cutoff ?? Infinity);
		const { outcome, hold, reason } =
			reply.kind === "temporary"
				? { outcome: "failed", hold: "failed", reason: "read" }
				: pairOutcome(candidates?.[position - 1], retryUntil <= Math.max(now, due));
		if (!hold) {
			if (
				retryUntil < (cutoff ?? resultExpiresAt(job) ?? Infinity) &&
				!(await tx.get(
					sql`UPDATE gallery_pair_member SET details=json_set(COALESCE(details,'{}'),'$.retryUntil',${retryUntil}) WHERE job_id=${job.id} AND position=${position} AND generation=${generation} AND cause=${cause} AND due=${due} RETURNING position`,
				))
			)
				throw Error("Pair cutoff was not recorded");
			if (retryUntil < (cutoff ?? resultExpiresAt(job) ?? Infinity)) cutoffs[position] = retryUntil;
			armed.push({
				position,
				due,
				cutoff: retryUntil,
				retry: { rank, tries, generation, cause, previousRevision: original ?? undefined },
			});
			continue;
		}
		cutoffs[position] = retryUntil;
		const stopped =
			await tx.get(sql`UPDATE gallery_pair_member SET due=NULL,outcome=${original ? "damaged" : outcome},hold=${original ? "failed" : hold},details=${JSON.stringify({ retryUntil, reason: original ? undefined : reason })}
 WHERE job_id=${job.id} AND position=${position} AND generation=${generation} AND cause=${cause} AND due=${due} AND attempt IS NULL RETURNING position`);
		if (
			!stopped ||
			!(await tx.get(sql`DELETE FROM gallery_staging WHERE position=${rank} AND job_id=${job.id}
 AND media_position=${position} AND attempt IS NULL AND bytes=0 RETURNING position`))
		)
			throw Error("Pair recovery could not stop the missing position");
	}
	if (Object.keys(cutoffs).length)
		job.save_outcome = await narrowPairIntent(tx, job, members, { cutoffs });
	return armed;
}
