import { sql } from "drizzle-orm";
import { resultExpiresAt } from "../services/jobs/result-window";
import { sameContract } from "../services/queue/review-signature";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { deliveryIdentity, sameDelivery } from "./job-delivery";
import type { PairMember } from "./pair-completion";
import { reviewSignerIn } from "./review-signature";

type Sign = Awaited<ReturnType<typeof reviewSignerIn>>;
type Member = Pick<PairMember, "position" | "generation" | "cause" | "cutoff">;

export function validPairGeneration(generation: number, cause: string) {
	return generation === 1
		? cause === "completion"
		: Number.isSafeInteger(generation) &&
				generation > 1 &&
				(cause === "retry" || cause === "download-again");
}

const limit = (n: number | null) => n === null || (Number.isSafeInteger(n) && n >= 0);

// The initial completion has no marker. Once either member advances, bind
// both roles and their independent limits, including a fileless sibling.
export function pairIntent(sign: Sign, job: ImageJob, members: readonly Member[]) {
	if (
		members.length !== 2 ||
		members[0].position !== 2 ||
		members[1].position !== 1 ||
		!members.every((m) => validPairGeneration(m.generation, m.cause) && limit(m.cutoff))
	)
		return;
	if (members.every((m) => m.generation === 1)) return null;
	if (!limit(job.expires_at)) return;
	const expiry =
		job.expires_at === null
			? { type: "null", value: null }
			: { type: "integer", value: String(job.expires_at) };
	const tuples = members.map((m) => [m.position, m.generation, m.cause, m.cutoff]);
	return JSON.stringify({
		pairIntent: 1,
		seal: sign("pair-intent-v1", deliveryIdentity(job), expiry, tuples),
	});
}

export function authenticPairIntent(sign: Sign, job: ImageJob, members: readonly Member[]) {
	const expected = pairIntent(sign, job, members);
	return expected === null
		? job.save_outcome === null
		: expected !== undefined &&
				typeof job.save_outcome === "string" &&
				sameContract(job.save_outcome, expected);
}

// Call in the same transaction after writing the new deadlines. Sign only
// the authenticated prior state plus explicit, non-increasing replacements.
export async function narrowPairIntent(
	tx: InstallationTransaction,
	job: ImageJob,
	members: readonly Member[],
	{
		expiresAt = job.expires_at,
		cutoffs = {},
	}: { expiresAt?: number | null; cutoffs?: Partial<Record<1 | 2, number>> },
) {
	if (job.save_outcome === null && members.every((m) => m.generation === 1)) return null;
	const sign = await reviewSignerIn(tx);
	const changed = { ...job, expires_at: expiresAt };
	const end = resultExpiresAt(changed) ?? 0;
	if (
		!authenticPairIntent(sign, job, members) ||
		(expiresAt ?? Infinity) > (job.expires_at ?? Infinity)
	)
		throw Error("Pair intent changed");
	const next = members.map((m) => {
		const cutoff = cutoffs[m.position];
		if (cutoff === undefined) return m;
		if (!Number.isSafeInteger(cutoff) || cutoff > Math.min(m.cutoff ?? Infinity, end))
			throw Error("Invalid pair deadline");
		return { ...m, cutoff };
	});
	const raw = pairIntent(sign, changed, next);
	if (!raw) throw Error("Invalid pair intent");
	const match = next.map(
		(m) =>
			sql`EXISTS(SELECT 1 FROM gallery_pair_member
			WHERE job_id=image_job.id AND position=${m.position} AND generation=${m.generation}
			AND cause=${m.cause} AND json_extract(details,'$.retryUntil') IS ${m.cutoff})`,
	);
	if (
		!(await tx.get(sql`UPDATE image_job SET save_outcome=${raw} WHERE ${sameDelivery(job)}
			AND typeof(expires_at) IN ('null','integer') AND expires_at IS ${expiresAt} AND save_outcome IS ${job.save_outcome} AND save_hold IS NULL
			AND ${sql.join(match, sql` AND `)} RETURNING id`))
	)
		throw Error("Pair deadlines changed");
	return raw;
}
