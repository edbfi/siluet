import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import type { TaskObservation } from "../providers/image-job";
import type { statusUpdate } from "../services/jobs/observation";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import { firstPairWork, pairOutcome } from "./pair-completion";
import { pairIntent } from "./pair-intent";
import { completedRemovalSnapshot, narrowCompletedRemoval } from "./pair-removal-receipt";
import type { PairAgainAuthorization } from "./pair-retry-access";
import { pairRetryDecision } from "./pair-retry-admission";
import { reviewSignerIn } from "./review-signature";

export function pairAgainDecision(
	job: ImageJob,
	reply: TaskObservation,
	update: ReturnType<typeof statusUpdate>["update"],
) {
	// Both explicit checks share Retry's authenticated pair and expiry rules.
	// Leave the signed raw expiry intact until admission can exchange the proof.
	const retry = pairRetryDecision(job, 2, reply, update);
	return {
		note: retry.note,
		crossed: update.completedObservation && retry.limit === undefined,
		pair: retry.pair,
		clipEnd: retry.expiresAt,
		limit: retry.limit,
		disputed: retry.disputed,
		expiresAt: job.expires_at,
		billing: update.billing && JSON.stringify(update.billing),
	};
}

export async function admitPairAgain(
	tx: InstallationTransaction,
	removal: PairAgainAuthorization["removal"],
	row: ImageJob,
	decision: ReturnType<typeof pairAgainDecision>,
	now: number,
) {
	const { job, raw, members } = removal;
	const generation = Math.max(...members.map((m) => m.generation)) + 1;
	if (
		!Number.isSafeInteger(generation) ||
		row.save_outcome !== raw ||
		row.save_hold !== "removed" ||
		row.expires_at !== job.expires_at ||
		row.pause_reason !== decision.note ||
		row.billing !== decision.billing ||
		!isDeepStrictEqual(await completedRemovalSnapshot(tx, job.id), { ...removal, job: row })
	)
		throw Error("Pair download is no longer authorized");

	// A failed check can only close positions by the local clock. A completion
	// for another task is not an observation of this job at all.
	if (decision.crossed) return { armed: [], recheckAt: undefined };
	const end = Math.min(removal.end, decision.clipEnd ?? Infinity);
	const next = members.map((member) => {
		const { position } = member;
		const until = Math.min(end, member.retryUntil, decision.limit ?? Infinity);
		const expired = member.reason === "expired" || until <= now;
		const cutoff = expired ? 0 : until;
		const { outcome, hold, reason } = expired
			? { outcome: "failed", hold: "failed", reason: "expired" }
			: pairOutcome(decision.pair?.[position - 1], false);
		const pending = outcome === "pending";
		return {
			position,
			cutoff,
			outcome,
			hold,
			details: JSON.stringify({ retryUntil: cutoff, reason }),
			generation: pending ? generation : member.generation,
			cause: pending ? ("download-again" as const) : member.cause,
			tries: pending ? 0 : member.tries,
			due: pending ? now : null,
			rank: null as number | null,
			original: null,
			attempt: null,
			bytes: pending ? 0 : null,
		};
	});
	// Even a missing sibling can cross its deadline while the transaction waits.
	const recheckAt = next
		.map((m) => m.cutoff)
		.filter((limit) => limit > now)
		.sort((a, b) => a - b)
		.at(0);
	// Check space for the whole grant under the observation's write lock.
	const count = next.filter((m) => m.due !== null).length;
	const tail =
		!decision.disputed &&
		count > 0 &&
		(await tx.get<{ rank: number }>(
			sql`SELECT COALESCE(MAX(position),0) AS rank FROM gallery_staging
			HAVING COALESCE(MAX(position),0) BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER - count}`,
		));
	if (!tail) {
		const changed = await narrowCompletedRemoval(tx, job.id, raw, {
			end,
			frameUntil: next[0].cutoff,
			videoUntil: next[1].cutoff,
		});
		row.save_outcome = changed.raw;
		row.expires_at = changed.job.expires_at;
		return { armed: [], recheckAt };
	}

	const armed = [];
	for (const [i, m] of next.entries()) {
		const prior = members[i];
		if (m.due !== null) {
			m.rank = tail.rank + armed.length + 1;
			if (
				!(await tx.get(sql`INSERT INTO gallery_staging(position,job_id,media_position)
				VALUES (${m.rank},${job.id},${m.position}) RETURNING position`))
			)
				throw Error("Pair download rank was not reserved");
			armed.push({
				position: m.position,
				due: now,
				cutoff: m.cutoff,
				retry: { rank: m.rank, tries: 0, generation, cause: m.cause },
			});
		}
		if (
			!(await tx.get(sql`UPDATE gallery_pair_member SET generation=${m.generation},cause=${m.cause},due=${m.due},
				tries=${m.tries},outcome=${m.outcome},hold=${m.hold},details=${m.details}
				WHERE job_id=${job.id} AND position=${m.position} AND generation=${prior.generation} AND cause=${prior.cause}
				AND due IS NULL AND attempt IS NULL AND hold IS ${prior.hold} AND outcome=${prior.outcome}
				AND tries=${prior.tries} AND details=${prior.details} RETURNING position`))
		)
			throw Error("Removed member changed");
	}
	const expiresAt = end < removal.end ? end : job.expires_at;
	const withheld = next.find((member) => member.rank === null)?.position;
	const intent = pairIntent(
		await reviewSignerIn(tx),
		{ ...row, expires_at: expiresAt },
		next,
		withheld,
	);
	if (
		!intent ||
		!(await tx.get(sql`UPDATE image_job SET save_hold=NULL,save_outcome=${intent},expires_at=${expiresAt}
			WHERE ${sameDelivery(job)} AND save_hold='removed' AND save_outcome=${raw} AND expires_at IS ${job.expires_at} RETURNING id`))
	)
		throw Error("Pair download was not recorded");
	row.save_outcome = intent;
	row.save_hold = null;
	row.expires_at = expiresAt;
	const after = await firstPairWork(tx, job.id, now, "settle");
	if (
		!after ||
		!isDeepStrictEqual(after.job, row) ||
		next.some((m, i) => !isDeepStrictEqual(after.members[i], { ...after.members[i], ...m }))
	)
		throw Error("Pair download changed before commit");
	return { armed, recheckAt };
}
