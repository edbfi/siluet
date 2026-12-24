import { type SQL, sql } from "drizzle-orm";
import type { TaskObservation } from "../providers/image-job";
import { observedHappyWanPair } from "../providers/toapis/video/happywan-pair";
import { observedSeedancePair } from "../providers/toapis/video/pair-result";
import { isSeedancePairModel } from "../providers/toapis/video/seedance-2-pair";
import { resultExpiresAt } from "../services/jobs/result-window";
import { isActive } from "../services/jobs/state";
import { validPairClaim } from "../services/queue/contracts/happywan-pair-claim";
import { capture } from "../services/queue/contracts/original-delivery";
import { validSeedancePairAgreement } from "../services/queue/contracts/seedance-pair-claim";
import { standaloneSharedJob } from "../services/queue/contracts/shared-video-claim";
import { deliveryRevision } from "./delivery-revision";
import type { OriginalRow } from "./gallery-original";
import { type ImageJob, unpausedSql } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { authenticPairIntent } from "./pair-intent";
import { isolatedPairSql } from "./pair-isolation";
import { authenticRetirement, liveRetirementRetry, type Retirement } from "./pair-retirement";
import { availableReviewSignerIn } from "./review-signature";
import { saveBackoff, saveTryLimit } from "./save-retry";
import { pairOutcomePresent } from "./set-retry";

type Candidate = NonNullable<ReturnType<typeof observedHappyWanPair>>[number];

export function pairOutcome(candidate: Candidate | undefined, expired: boolean) {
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
	return !!(await tx.get(sql`SELECT 1 FROM image_job WHERE id=${job.id} AND NOT ${pairOutcomePresent}
 AND NOT EXISTS (SELECT 1 FROM gallery_pair_member WHERE job_id=${job.id})
 AND NOT EXISTS (SELECT 1 FROM gallery_staging WHERE job_id=${job.id} AND media_position>0)`));
}

// Through first completion an earlier task expiry bounds both files.
// Later Refresh can shorten the Save deadline only with a supported clip.
// This never changes the separate authenticated Jobs link window.
export function pairExpiry(
	job: ImageJob,
	reply: TaskObservation,
	throughFirstCompletion: boolean,
	now: number,
	members?: readonly PairMember[],
) {
	if (
		!job.task_id ||
		reply.kind !== "observed" ||
		reply.expiresAt === null ||
		!Number.isSafeInteger(reply.expiresAt) ||
		reply.expiresAt < 0
	)
		return job.expires_at;
	const clip = observedHappyWanPair(reply, job.task_id)?.[0];
	if (
		!throughFirstCompletion &&
		(clip?.state !== "available" ||
			!members?.some(
				(m) =>
					scheduledRetirement(job, m, now) ||
					(m.hold === null &&
						(m.due !== null ||
							m.outcome === "captured" ||
							(m.outcome === "damaged" && m.candidate))),
			))
	)
		return job.expires_at;
	if (job.expires_at !== null && (!Number.isSafeInteger(job.expires_at) || job.expires_at < 0))
		return job.expires_at;
	return Math.min(job.expires_at ?? Infinity, reply.expiresAt);
}

function completionCandidates(job: ImageJob, reply: TaskObservation, taskId: string) {
	if (!isSeedancePairModel(job.model)) return observedHappyWanPair(reply, taskId);
	if (job.business_id === null || job.business_id === "")
		throw Error("Missing Seedance business ID");
	const delivery = observedSeedancePair(reply, {
		model: job.model,
		business: job.business_id,
		taskId,
	});
	// A matched but unusable result has pair:null and keeps the charge.
	if (!delivery) throw Error("Missing Seedance pair completion");
	return delivery.pair;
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
	const candidates = completionCandidates(job, reply, job.task_id);
	const retryUntil = resultExpiresAt(job) ?? 0;
	const armed: { position: 1 | 2; due: number }[] = [];
	// The global FIFO rank is assigned by insertion order.
	for (const position of [2, 1] as const) {
		const { outcome, hold, reason } = pairOutcome(candidates?.[position - 1], retryUntil <= now);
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
		if (!hold) armed.push({ position, due: now });
	}
	return armed;
}

export const pairAttempt = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export type PairMember = {
	generation: number;
	cause: "completion" | "retry" | "download-again";
	position: 1 | 2;
	due: number | null;
	attempt: string | null;
	claimed_at: number | null;
	rank: number | null;
	cleanup: string | null;
	staging_token: string | null;
	bytes: number | null;
	retirement?: Retirement;
	candidate?: OriginalRow;
	cutoff: number | null;
	tries: number;
	original: string | null;
	available: number | null;
	writing_attempt: string | null;
	digest: string | null;
	details: string | null;
	file_identity: string | null;
	size: number | null;
	reason: string | null;
	outcome: string;
	hold: string | null;
	classification: string | null;
	revision: string | null;
	width: number | null;
	height: number | null;
	saved_at: number | null;
	duration_ms: number | null;
};
export function pairJobs(target: SQL, settle: boolean) {
	return sql`SELECT * FROM image_job WHERE ${target}
		AND state='completed' AND completion_seen=1 AND ${settle ? sql`1` : unpausedSql} AND save_hold IS NULL
		AND (save_outcome IS NULL OR (typeof(save_outcome)='text' AND length(CAST(save_outcome AS BLOB))<=128
 AND typeof(expires_at) IN ('null','integer'))) AND ${isolatedPairSql}`;
}

// Pair and staging attempts are unique within each table. Ordinary Save
// and committed originals can still claim the same token across tables.
export function uncommittedPairToken(token: string | SQL) {
	return sql`NOT EXISTS (SELECT 1 FROM gallery_original WHERE writing_attempt=${token})
		AND NOT EXISTS (SELECT 1 FROM image_job WHERE save_attempt=${token})`;
}

export function pairMembers(
	target: SQL,
	submitted: number | SQL,
	now: number,
	batch?: { original: SQL; uncommitted: SQL },
) {
	const uncommitted = batch?.uncommitted ?? uncommittedPairToken(sql`s.attempt`);
	// Only the staging row retains a stopped writer's token while cleanup is outstanding.
	// An unrelated or malformed charge must never become cleanup authority.
	const cleanup = sql`(m.attempt IS NULL AND s.bytes=${capture.bytes} AND s.position>0
		AND s.attempt IS NOT NULL AND json_type(m.details,'$.retirement') IS NULL
		AND NOT EXISTS (SELECT 1 FROM gallery_pair_member WHERE attempt=s.attempt)
		AND ${uncommitted})`;
	return sql`SELECT ${batch ? sql`m.job_id,` : sql.empty()} m.position,m.generation,m.cause,m.due,m.attempt,m.claimed_at,m.tries,s.position AS rank,s.attempt AS staging_token,s.bytes,json_extract(m.details,'$.retryUntil') AS cutoff, CASE WHEN ${cleanup} THEN s.attempt END AS cleanup,m.hold,m.outcome,m.details,
		m.revision,m.width,m.height,m.saved_at,m.duration_ms,o.revision AS original,o.available,o.writing_attempt,o.digest,o.file_identity,o.classification,o.size,o.reason
		FROM gallery_pair_member m ${batch ? sql`JOIN image_job j ON j.id=m.job_id` : sql.empty()} LEFT JOIN gallery_staging s ON s.job_id=m.job_id AND s.media_position=m.position
		LEFT JOIN gallery_original o ON o.job_id=m.job_id AND o.position=m.position AND o.candidate=0
		WHERE ${target} AND (m.revision IS NULL OR (o.revision=m.revision AND o.available=1 AND o.classification='verified'))
		AND (m.due IS NULL OR (m.due - CASE m.tries WHEN 0 THEN 0 WHEN 1 THEN ${saveBackoff[0]} WHEN 2 THEN ${saveBackoff[1]} END
			BETWEEN ${submitted} AND ${now} AND
			((m.attempt IS NULL AND s.attempt IS NULL AND s.bytes=0) OR ${cleanup} OR
			(m.claimed_at BETWEEN m.due AND ${now} AND m.attempt=s.attempt AND s.bytes=${capture.bytes} AND ${uncommitted}))))
		AND ((o.revision IS NULL AND (
			(m.due IS NOT NULL AND m.outcome='pending')
			OR (m.due IS NULL AND (s.position IS NULL OR (m.outcome='failed' AND ${cleanup})) AND (
				(m.outcome IN ('failed','missing') AND m.hold='failed')
				OR (m.outcome='unsupported' AND m.hold='unsupported')))))
			OR (o.size<=${capture.bytes} AND o.kind=CASE m.position WHEN 1 THEN 'video' ELSE 'image' END
				AND o.reported_width IS NULL AND o.reported_height IS NULL AND o.report_mismatch=0
				AND json_type(m.details,'$.retryUntil')='integer'
				AND NOT EXISTS (SELECT 1 FROM gallery_staging WHERE attempt=o.writing_attempt AND position IS NOT s.position)
				AND NOT EXISTS (SELECT 1 FROM gallery_pair_member WHERE attempt=o.writing_attempt)
				AND ${
					batch?.original ??
					sql`NOT EXISTS (SELECT 1 FROM image_job WHERE save_attempt=o.writing_attempt)
				AND NOT EXISTS (SELECT 1 FROM gallery_original x WHERE x.writing_attempt=o.writing_attempt AND x.revision<>o.revision)`
				}
				AND ((o.available=0 AND m.due IS NULL AND m.hold IS NULL AND m.outcome='unavailable')
					OR (o.available=1 AND (
						(m.due IS NULL AND m.hold IS NULL AND ((o.classification='pending' AND m.outcome='captured')
							OR (o.classification='verified' AND m.outcome='saved' AND m.revision=o.revision)
							OR (o.classification='unsupported' AND m.outcome='unsupported')))
						OR (o.classification='damaged' AND m.outcome='damaged' AND (m.tries>0 OR m.cause='retry')))))))
		ORDER BY m.position DESC`;
}

// Inspect both current generations. A pending sibling may have its own
// writer, but its rank and charge must agree with the member's attempt.
// Settlement can inspect paused work. A started transfer can finish after expiry.
export const firstPairWork = readPairWork.bind(null, "happywan");
export const seedanceCompletionWork = readPairWork.bind(null, "seedance");

async function readPairWork(
	profile: "happywan" | "seedance",
	tx: Pick<InstallationTransaction, "get" | "all">,
	id: string,
	now: number,
	purpose: "retrieve" | "settle" | "commit" = "retrieve",
) {
	if (!Number.isSafeInteger(now)) return;
	const job = await tx.get<ImageJob>(pairJobs(sql`id=${id}`, purpose === "settle"));
	if (
		!job?.task_id ||
		job.submission_recorded_at === null ||
		now < job.submission_recorded_at ||
		(purpose === "retrieve" && now >= (resultExpiresAt(job) ?? 0)) ||
		(purpose === "commit" && !resultExpiresAt(job) && job.expires_at !== 0)
	)
		return;
	const sign = await availableReviewSignerIn(tx);
	if (!sign) return;
	if (!validPairWork(job, sign, profile)) return;
	const members = await tx.all<PairMember>(
		pairMembers(sql`m.job_id=${id}`, job.submission_recorded_at, now),
	);
	if (members.length !== 2) return;
	const candidates = await tx.all<OriginalRow>(
		sql`SELECT * FROM gallery_original WHERE job_id=${id} AND candidate=1`,
	);
	const removed = await tx.all<{ revision: string }>(
		sql`SELECT revision FROM gallery_original_removal WHERE job_id=${id}`,
	);
	const tombstones = new Set(removed.map((r) => r.revision));
	return validatePairMembers(tx, job, members, candidates, tombstones, sign);
}

export function validPairWork(
	job: ImageJob,
	sign: NonNullable<Awaited<ReturnType<typeof availableReviewSignerIn>>>,
	profile: "happywan" | "seedance",
) {
	if (profile === "happywan") return validPairClaim(job, sign);
	// An unsigned intent is valid only for generation one on both members.
	return (
		profile === "seedance" &&
		job.save_outcome === null &&
		standaloneSharedJob(job) &&
		validSeedancePairAgreement(job, sign, "handoff")
	);
}

function validSeedanceReplacement(m: PairMember) {
	if (m.rank === null || m.original === null) return true;
	if (m.tries < 1) return false;
	// validatePairMembers already checked the removal, both owners and the charge.
	// Retry timing can expire independently of that proof.
	if (m.retirement) {
		return (
			m.attempt === null &&
			m.claimed_at === null &&
			m.cleanup === null &&
			m.tries <= saveTryLimit &&
			(m.tries < saveTryLimit || m.outcome === "damaged") &&
			(m.retirement.kind !== "promoted" ||
				(m.available === 1 && (m.outcome !== "damaged" || m.tries >= 2))) &&
			(!m.retirement.candidate ||
				(m.tries === 2 &&
					m.available === 1 &&
					m.retirement.candidate.reason === (m.position === 1 ? "container" : "decode")))
		);
	}
	// Require canonical details because json_remove drops only the first duplicate key.
	if (m.details !== JSON.stringify({ retryUntil: m.cutoff, previousRevision: m.original }))
		return false;
	// A stopped replacement can still own the cleanup charge even if the prior was lost.
	if (m.due === null && !m.candidate) return !!m.cleanup && m.tries <= saveTryLimit;
	if (m.available !== 1 || m.tries >= saveTryLimit) return false;
	return !m.candidate || (m.cleanup === null && m.candidate.file_identity !== m.file_identity);
}

export async function validatePairMembers(
	tx: Pick<InstallationTransaction, "get">,
	job: ImageJob,
	members: PairMember[],
	candidates: OriginalRow[],
	tombstones: Set<string>,
	sign: NonNullable<Awaited<ReturnType<typeof availableReviewSignerIn>>>,
	owners?: { candidate: (token: string) => boolean; retirement: (r: Retirement) => boolean },
) {
	const intent = authenticPairIntent(sign, job, members);
	if (!intent) return;
	const [frame, video] = members;
	if (
		members.some((m) => m.position === intent.withheld && (m.rank !== null || m.original !== null))
	)
		return;
	if (
		frame.rank !== null &&
		video.rank !== null &&
		(frame.generation !== video.generation ||
			frame.cause !== video.cause ||
			frame.cause === "retry" ||
			(frame.original === null && video.original === null && frame.rank >= video.rank))
	)
		return;
	const attempts = new Set<string>();
	for (const m of members) {
		const details = m.details && JSON.parse(m.details);
		if ((details?.retryUntil ?? null) !== m.cutoff) return;
		const retiring = details?.retirement as Retirement | undefined;
		const candidate = candidates.find((c) => c.position === m.position);
		if (candidate) {
			if (
				retiring !== undefined ||
				m.attempt !== null ||
				m.due !== null ||
				m.hold !== null ||
				!m.rank ||
				!m.original ||
				m.classification !== "damaged" ||
				details.previousRevision !== m.original ||
				candidate.available !== 1 ||
				candidate.classification !== "pending" ||
				m.bytes !== capture.bytes ||
				m.staging_token !== candidate.writing_attempt ||
				!pairAttempt.test(candidate.writing_attempt) ||
				candidate.writing_attempt === m.writing_attempt ||
				candidate.kind !== (m.position === 1 ? "video" : "image") ||
				candidate.size > capture.bytes ||
				candidate.reported_width !== null ||
				candidate.reported_height !== null ||
				candidate.report_mismatch ||
				!/^\d+\/\d+\/\d+$/.test(candidate.file_identity) ||
				candidate.revision !==
					deliveryRevision(job, candidate.writing_attempt, m.position, candidate.digest) ||
				(owners
					? !owners.candidate(candidate.writing_attempt)
					: await tx.get(sql`SELECT 1 FROM gallery_pair_member WHERE attempt=${candidate.writing_attempt}
					UNION ALL SELECT 1 FROM image_job WHERE save_attempt=${candidate.writing_attempt}
					UNION ALL SELECT 1 FROM gallery_original WHERE writing_attempt=${candidate.writing_attempt} AND revision<>${candidate.revision} LIMIT 1`))
			)
				return;
			m.candidate = candidate;
		} else if (retiring !== undefined) {
			if (
				!retiring ||
				!m.original ||
				!tombstones.delete(retiring.revision) ||
				attempts.has(retiring.attempt) ||
				!(await authenticRetirement(tx, job, m, retiring, owners?.retirement))
			)
				return;
			attempts.add(retiring.attempt);
			if (m.due !== null || (m.outcome === "damaged" && m.hold !== "failed")) return;
			m.retirement = retiring;
		} else if (m.original) {
			if (m.due !== null && m.rank === null) return;
			if (m.outcome === "damaged" && m.hold !== (m.due === null ? "failed" : null)) return;
			if (
				m.rank !== null &&
				(details.previousRevision !== m.original ||
					m.classification !== "damaged" ||
					(m.due === null && !m.cleanup))
			)
				return;
		}
		if (m.rank !== null && (!Number.isSafeInteger(m.rank) || m.rank < 1)) return;
		if (
			(m.cleanup !== null && !pairAttempt.test(m.cleanup)) ||
			(m.attempt !== null && !pairAttempt.test(m.attempt))
		)
			return;
		if (
			m.original &&
			(!m.writing_attempt ||
				!pairAttempt.test(m.writing_attempt) ||
				!m.file_identity ||
				!/^\d+\/\d+\/\d+$/.test(m.file_identity) ||
				!m.digest ||
				m.original !== deliveryRevision(job, m.writing_attempt, m.position, m.digest))
		)
			return;
	}
	if (tombstones.size) return;
	if (isSeedancePairModel(job.model) && !members.every(validSeedanceReplacement)) return;
	return { job, members };
}

// Only for expiry and display. Releasing a retry still checks the actual clock.
export function unexpiredRetirementRetry(job: ImageJob, member: PairMember, now: number) {
	const at = member.retirement?.classifiedAt;
	const time =
		isSeedancePairModel(job.model) && at !== undefined && Number.isSafeInteger(at)
			? Math.max(now, at)
			: now;
	return scheduledRetirement(job, member, time);
}

export function scheduledRetirement(
	job: ImageJob,
	member: Pick<
		NonNullable<Awaited<ReturnType<typeof firstPairWork>>>["members"][number],
		"tries" | "available" | "retirement" | "cutoff" | "cause"
	>,
	now: number,
) {
	return (
		member.available === 1 &&
		!!member.retirement &&
		(member.tries === 2 || (member.tries === 1 && member.cause === "retry")) &&
		liveRetirementRetry(job, member.retirement, member.cutoff, now, member.tries)
	);
}
