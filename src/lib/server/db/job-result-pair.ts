import { sql } from "drizzle-orm";
import { toapisOrigin } from "../../shared/providers/toapis-origin";
import type { TaskObservation } from "../providers/image-job";
import { matchesBillingOnly, observedResultLinks } from "../providers/result-links";
import { pairCompletion } from "../providers/toapis/video/happywan-pair";
import { validPairClaim } from "../services/queue/contracts/happywan-pair-claim";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import type { ResultLink, ResultObservation } from "./job-result-links";
import { availableReviewSignerIn } from "./review-signature";

export class PairObservationCancelled extends Error {}

export async function permitsPair(
	db: Pick<InstallationTransaction, "get">,
	job: ImageJob,
	offlinePair?: () => boolean,
) {
	if (!offlinePair?.() || !job.task_id || job.state !== "completed") return false;
	const sign = await availableReviewSignerIn(db);
	return !!sign && validPairClaim(job, sign);
}

// Only the pair decoder can supply both positions. A single-video reply
// with the same task and model has no authority over this window.
export function pairRecorder(
	offlinePair: (() => boolean) | undefined,
	now: () => number,
	writeResult: (
		tx: InstallationTransaction,
		observation: ResultObservation,
		pair: boolean,
		clock: () => number,
	) => Promise<boolean | undefined>,
) {
	return async function recordPair(
		tx: InstallationTransaction,
		job: ImageJob,
		reply: TaskObservation,
		observedAt: number,
		firstCompletion: boolean,
	) {
		if (
			!job.task_id ||
			reply.kind !== "observed" ||
			reply.state !== "completed" ||
			!pairCompletion(reply, job.task_id) ||
			!Number.isSafeInteger(observedAt) ||
			observedAt < (job.submission_recorded_at ?? job.created_at) ||
			!(await permitsPair(tx, job, offlinePair))
		)
			return;
		// Reject stale reads before applying even a shorter task expiry.
		if (
			await tx.get(
				sql`SELECT 1 FROM job_result_link WHERE job_id=${job.id} AND observed_at>${observedAt} LIMIT 1`,
			)
		)
			return;
		const expected = { provider: job.provider, model: job.model, taskId: job.task_id };
		const rejected = matchesBillingOnly(reply, expected);
		if (rejected && !firstCompletion) return;
		const candidates = observedResultLinks(reply, expected);
		if (!candidates && !rejected) return;
		const links: ResultLink[] = [];
		const gaps: NonNullable<ResultObservation["gaps"]>[number][] = [];
		for (const { position, role, ...candidate } of candidates ?? []) {
			if (candidate.state === "available") links.push({ position, role, url: candidate.url });
			else gaps.push({ position, role, state: candidate.state });
		}
		// A withdrawn fixture or invalid clock cancels link storage alone.
		// Keep the outer status and billing transaction independent.
		const cancelled = new PairObservationCancelled("Pair link observation withdrawn");
		let latest = observedAt;
		const clock = () => {
			const time = now();
			if (!Number.isSafeInteger(time) || time < latest || !offlinePair?.()) {
				throw cancelled;
			}
			latest = time;
			return time;
		};
		try {
			return await tx.transaction(async (nested) => {
				clock();
				const expiryChanged = await writeResult(
					nested,
					{
						job,
						origin: toapisOrigin,
						observedAt,
						// Include earlier active observations only when opening the window.
						// A later Save refresh might fail Jobs position checks.
						expiresAt:
							firstCompletion && job.expires_at !== null
								? Math.min(job.expires_at, reply.expiresAt ?? Infinity)
								: reply.expiresAt,
						firstCompletion,
						links,
						gaps,
					},
					true,
					clock,
				);
				clock();
				return expiryChanged;
			});
		} catch (error) {
			if (error !== cancelled) throw error;
		}
	};
}
