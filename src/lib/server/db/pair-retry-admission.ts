import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import type { TaskObservation } from "../providers/image-job";
import { observedHappyWanPair, pairCompletion } from "../providers/toapis/video/happywan-pair";
import type { statusUpdate } from "../services/jobs/observation";
import { resultExpiresAt } from "../services/jobs/result-window";
import { recoverableSavePause } from "../services/jobs/state";
import { type ImageJob, isReadPaused } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import { firstPairWork, type PairMember } from "./pair-completion";
import { authenticPairIntent, pairIntent } from "./pair-intent";
import { pairRetryReason } from "./pair-retry-access";
import { reviewSignerIn } from "./review-signature";

// An authenticated completion clears a recoverable pause even when neither
// primary is usable. Only a supported clip can narrow the shared window.
export function pairRetryDecision(
	job: ImageJob,
	position: 1 | 2,
	reply: TaskObservation,
	update: ReturnType<typeof statusUpdate>["update"],
) {
	if (
		!job.task_id ||
		reply.kind !== "observed" ||
		reply.state !== "completed" ||
		!update.completedObservation ||
		update.state !== "completed" ||
		!pairCompletion(reply, job.task_id)
	) {
		const note = update.completedObservation ? job.pause_reason : update.note;
		return { position, note, expiresAt: job.expires_at };
	}
	const limit = reply.expiresAt;
	const valid = limit === null || (Number.isSafeInteger(limit) && limit > 0);
	const pair = valid && observedHappyWanPair(reply, job.task_id);
	const expiresAt =
		pair && pair[0].state === "available" && limit !== null
			? Math.min(job.expires_at ?? Infinity, limit)
			: job.expires_at;
	return {
		position,
		note: null,
		expiresAt,
		limit: valid ? limit : null,
		pair: pair || undefined,
		disputed: update.billing?.status === "conflicting",
		available:
			!!pair &&
			pair[position - 1].state === "available" &&
			update.billing?.status !== "conflicting",
	};
}

// The caller authenticates the settled snapshot before updating status.
// Keep both writes and the new seal inside that same immediate transaction.
export async function admitPairRetry(
	tx: InstallationTransaction,
	{ job, members }: { job: ImageJob; members: readonly PairMember[] },
	row: ImageJob,
	decision: ReturnType<typeof pairRetryDecision>,
	now: number,
	priorUnchanged?: (member: PairMember) => Promise<boolean>,
) {
	const { position, available, limit } = decision;
	if (limit === undefined) return [];
	const member = members.find((m) => m.position === position);
	const sign = await reviewSignerIn(tx);
	const intent = authenticPairIntent(sign, job, members);
	if (
		!member?.details ||
		!pairRetryReason(member) ||
		members.some((m) => m.rank !== null || m.outcome === "captured") ||
		(isReadPaused(job.pause_reason) && !recoverableSavePause(job.pause_reason)) ||
		!intent ||
		row.save_outcome !== job.save_outcome ||
		row.expires_at !== decision.expiresAt ||
		row.pause_reason !== decision.note
	)
		throw Error("Pair retry is no longer authorized");
	const end = Math.min(resultExpiresAt(row) ?? 0, member.cutoff ?? Infinity, limit ?? Infinity);
	const write = async (db: InstallationTransaction, next: PairMember) => {
		const expected = members.map((m) => (m.position === position ? next : m));
		// A shorter deadline alone cannot revive the file left out of Download again.
		const admitted = next.generation !== member.generation;
		const withheld = admitted && intent.withheld === position ? undefined : intent.withheld;
		const raw = pairIntent(sign, row, expected, withheld);
		if (
			raw === undefined ||
			!(await db.get(sql`UPDATE gallery_pair_member SET generation=${next.generation},cause=${next.cause},due=${next.due},
				tries=${next.tries},outcome=${next.outcome},hold=${next.hold},details=${next.details}
				WHERE job_id=${job.id} AND position=${position} AND generation=${member.generation} AND cause=${member.cause}
				AND due IS NULL AND attempt IS NULL AND hold='failed' AND outcome=${member.outcome}
				AND tries=${member.tries} AND details IS ${member.details} RETURNING position`)) ||
			!(await db.get(sql`UPDATE image_job SET save_outcome=${raw} WHERE ${sameDelivery(job)}
				AND expires_at IS ${row.expires_at} AND save_outcome IS ${job.save_outcome} AND save_hold IS NULL RETURNING id`))
		)
			throw Error("Pair retry was not recorded");
		const after = await firstPairWork(db, job.id, now, "settle");
		if (!isDeepStrictEqual(after, { job: { ...row, save_outcome: raw }, members: expected }))
			throw Error("Pair retry changed before commit");
		return raw;
	};

	const previousRevision = member.original ?? undefined;
	if (available && now < end && (!previousRevision || (await priorUnchanged?.(member)))) {
		// If the fallback changes during the write, roll back only the grant.
		// The observation and any earlier deadlines must still take effect.
		const changed = new Error("Pair original changed");
		try {
			const admitted = await tx.transaction(async (nested) => {
				const charge = await nested.get<{ position: number }>(
					sql`INSERT INTO gallery_staging(position,job_id,media_position)
						SELECT COALESCE(MAX(position),0)+1,${job.id},${position} FROM gallery_staging
						HAVING COALESCE(MAX(position),0) BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER - 1} RETURNING position`,
				);
				if (!charge) return;
				const rank = charge.position;
				const generation = member.generation + 1;
				const raw = await write(nested, {
					...member,
					rank,
					generation,
					cause: "retry",
					due: now,
					tries: 0,
					bytes: 0,
					hold: null,
					outcome: previousRevision ? "damaged" : "pending",
					cutoff: end,
					details: JSON.stringify({ retryUntil: end, previousRevision }),
				});
				if (previousRevision && !(await priorUnchanged?.(member))) throw changed;
				return {
					raw,
					retry: { rank, tries: 0, generation, cause: "retry" as const, previousRevision },
				};
			});
			if (admitted) {
				row.save_outcome = admitted.raw;
				return [{ position, due: now, cutoff: end, retry: admitted.retry }];
			}
		} catch (error) {
			if (error !== changed) throw error;
		}
	}

	const next = { ...member };
	if (end < (member.cutoff ?? resultExpiresAt(job) ?? 0)) {
		next.cutoff = end;
		const prior = JSON.parse(member.details);
		next.details = JSON.stringify({
			retryUntil: end,
			reason: prior.reason,
			previousRevision: prior.previousRevision,
		});
	}
	if (next.cutoff !== member.cutoff || row.expires_at !== job.expires_at)
		row.save_outcome = await write(tx, next);
	return [];
}
