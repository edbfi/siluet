import { sql } from "drizzle-orm";
import { isSharedOriginal } from "../services/queue/review-signature";
import type { OriginalRow } from "./gallery-original";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import {
	type PairMember,
	pairAttempt,
	pairJobs,
	pairMembers,
	validatePairMembers,
	validPairWork,
} from "./pair-completion";
import type { Retirement } from "./pair-retirement";
import { availableReviewSignerIn } from "./review-signature";

export const pairBatchLimit = 16;
type Reader = Pick<InstallationTransaction, "get" | "all">;
type Work = NonNullable<Awaited<ReturnType<typeof validatePairMembers>>>;
const values = (ids: readonly string[]) =>
	ids.length
		? sql.join(
				ids.map((id) => sql`${id}`),
				sql`,`,
			)
		: sql`NULL`;

// Neither writing_attempt nor save_attempt is indexed. Aggregate their
// global ownership once for this batch, including conflicts outside these jobs.
async function ownership(db: Reader, ids: readonly string[], originals: OriginalRow[]) {
	const tokens = new Set(
		originals
			.map((o) => o.writing_attempt)
			.filter((t) => typeof t === "string" && pairAttempt.test(t)),
	);
	const revisions = new Set<string>();
	const charges = await db.all<{
		attempt: string | null;
		details: string | null;
	}>(sql`SELECT s.attempt,m.details
		FROM gallery_pair_member m LEFT JOIN gallery_staging s ON s.job_id=m.job_id AND s.media_position=m.position
		WHERE m.job_id IN (${values(ids)})`);
	for (const { attempt, details } of charges) {
		if (typeof attempt === "string" && pairAttempt.test(attempt)) tokens.add(attempt);
		const r = details && JSON.parse(details).retirement;
		if (
			r &&
			typeof r === "object" &&
			!Array.isArray(r) &&
			typeof r.attempt === "string" &&
			pairAttempt.test(r.attempt) &&
			typeof r.revision === "string" &&
			/^[a-f0-9]{32}$/.test(r.revision)
		) {
			tokens.add(r.attempt);
			revisions.add(r.revision);
		}
	}
	const attempts = values([...tokens]);
	const counts = await db.all<{
		token: string;
		n: number;
	}>(sql`SELECT writing_attempt AS token,COUNT(*) AS n FROM gallery_original
		WHERE writing_attempt IN (${attempts}) GROUP BY writing_attempt`);
	const writers = new Map(counts.map((row) => [row.token, row.n]));
	const busy = await db.all<{
		token: string;
		ordinary: number;
	}>(sql`SELECT DISTINCT save_attempt AS token,1 AS ordinary FROM image_job WHERE save_attempt IN (${attempts})
		UNION ALL SELECT attempt AS token,0 AS ordinary FROM gallery_pair_member WHERE attempt IN (${attempts})`);
	const ordinary = new Set(busy.filter((row) => row.ordinary).map((row) => row.token));
	const claimed = new Set(busy.map((row) => row.token));
	const staged = await db.all<{ attempt: string; position: number }>(
		sql`SELECT attempt,position FROM gallery_staging WHERE attempt IN (${attempts})`,
	);
	const ranks = new Map(staged.map((row) => [row.attempt, row.position]));
	const live = await db.all<{ revision: string }>(
		sql`SELECT revision FROM gallery_original WHERE revision IN (${values([...revisions])})
		UNION SELECT revision FROM gallery_pair_member WHERE revision IN (${values([...revisions])})`,
	);
	const uncommitted = (token: string) => !ordinary.has(token) && !writers.has(token);
	const sole = (token: string) => !claimed.has(token) && writers.get(token) === 1;
	return {
		original: sql`o.writing_attempt IN (${values([...tokens].filter(sole))})`,
		uncommitted: sql`s.attempt IN (${values([...tokens].filter(uncommitted))})`,
		candidate: sole,
		retirement: (r: Retirement) =>
			revisions.has(r.revision) &&
			tokens.has(r.attempt) &&
			!claimed.has(r.attempt) &&
			!writers.has(r.attempt) &&
			(!ranks.has(r.attempt) || ranks.get(r.attempt) === r.rank) &&
			!live.some((row) => row.revision === r.revision),
	};
}

// Read under one installation.use. No transfer or retry authority.
// Jobs and ordinary cleanup keep their HappyWan-only reader.
export const settledPairBatch = readPairBatch.bind(null, "happywan");

async function readPairBatch(
	profile: "happywan" | "seedance",
	db: Reader,
	ids: readonly string[],
	now: number,
	signer?: Awaited<ReturnType<typeof availableReviewSignerIn>>,
) {
	if (!Number.isSafeInteger(now) || ids.length > pairBatchLimit || new Set(ids).size !== ids.length)
		throw Error("Invalid pair batch");
	const result = new Map<string, Work>();
	const valid = ids.filter((id) => typeof id === "string" && isSharedOriginal(id));
	if (!valid.length) return result;
	const rows = await db.all<ImageJob>(pairJobs(sql`id IN (${values(valid)})`, true));
	const sign = signer ?? (await availableReviewSignerIn(db));
	if (!sign) return result;
	const jobs = rows.filter(
		(job) =>
			job.task_id &&
			job.submission_recorded_at !== null &&
			now >= job.submission_recorded_at &&
			validPairWork(job, sign, profile),
	);
	if (!jobs.length) return result;
	const targets = jobs.map((job) => job.id);
	const keys = values(targets);
	const originals = await db.all<OriginalRow>(
		sql`SELECT * FROM gallery_original WHERE job_id IN (${keys}) AND position<=2`,
	);
	const owners = await ownership(db, targets, originals);
	const members = await db.all<PairMember & { job_id: string }>(
		pairMembers(sql`m.job_id IN (${keys})`, sql`j.submission_recorded_at`, now, owners),
	);
	const removed = await db.all<{
		job_id: string;
		n: number;
		first: string;
		last: string;
	}>(sql`SELECT job_id,COUNT(*) AS n,MIN(revision) AS first,MAX(revision) AS last
		FROM gallery_original_removal WHERE job_id IN (${keys}) GROUP BY job_id`);
	for (const job of jobs) {
		const pair = members.filter((m) => m.job_id === job.id).map(({ job_id, ...member }) => member);
		const deleted = removed.find((r) => r.job_id === job.id);
		if (deleted && deleted.n > 2) continue;
		const candidates = originals.filter((o) => o.job_id === job.id && o.candidate === 1);
		const tombstones = new Set(deleted ? [deleted.first, deleted.last] : []);
		const work = await validatePairMembers(db, job, pair, candidates, tombstones, sign, owners);
		if (work) result.set(job.id, work);
	}
	return result;
}

export async function pairTileIds(db: Reader) {
	const rows = await db.all<{ job_id: string }>(
		sql`SELECT DISTINCT job_id FROM gallery_pair_member WHERE revision IS NOT NULL ORDER BY job_id DESC`,
	);
	return rows.map(({ job_id }) => job_id);
}

export async function pairTileBatch(
	db: Reader,
	ids: readonly string[],
	enabled: () => boolean,
	profile: "happywan" | "seedance",
) {
	if (!enabled()) return null;
	const result = await readPairBatch(profile, db, ids, Number.MAX_SAFE_INTEGER);
	return enabled() ? result : null;
}
