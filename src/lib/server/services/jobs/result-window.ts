import type { ImageJob } from "../../db/image-job-store";
import { hasLayerBinding, hasSetBinding } from "../queue/contracts/original-set-binding";
import { isProductionOriginal, isSharedOriginal } from "../queue/review-signature";
import type { OriginalDelivery } from "./tracking";

/** Poyo.ai: "generated files stay accessible for 3 days" (task-management/status.md:653). */
export const poyoResultWindowMs = 3 * 86_400_000;
// Task retention evidence for both providers lives in db/status-cycle.ts.
export const resultWindowMs = { poyo: poyoResultWindowMs, toapis: 30 * 86_400_000 };

/** When a result's links stop working, if known: ToAPIs' expires_at, Poyo.ai's 3 days. */
export function linksExpireAt(
	job: Pick<ImageJob, "expires_at" | "provider" | "submission_recorded_at" | "created_at">,
) {
	if (job.expires_at !== null) return job.expires_at;
	const from = job.submission_recorded_at ?? job.created_at;
	return job.provider === "poyo" ? from + poyoResultWindowMs : null;
}

/** Jobs and the status cycle use the effective production deadline. Keep
 * provider-reported expiry in storage. Malformed timestamps close retrieval. */
export function resultExpiresAt(
	job: Pick<ImageJob, "id" | "provider" | "submission_recorded_at" | "created_at" | "expires_at">,
) {
	if (!isProductionOriginal(job.id)) return job.expires_at;
	if (job.provider !== "poyo" && !(job.provider === "toapis" && isSharedOriginal(job.id))) return 0;
	const start = job.submission_recorded_at ?? job.created_at;
	if (!Number.isSafeInteger(start) || start < 0) return 0;
	const retention = start + resultWindowMs[job.provider];
	const expiry = job.expires_at ?? retention;
	return Number.isSafeInteger(retention) && Number.isSafeInteger(expiry) && expiry >= 0
		? Math.min(expiry, retention)
		: 0;
}

export const originalLinkLifetimeMs = 86_400_000;

/** Keep the first observation's deadline through restart and backoff. Explicit Retry clears it. */
export function originalRetryUntil(job: Pick<ImageJob, "id" | "save_outcome">) {
	if (!isProductionOriginal(job.id) || !job.save_outcome) return Infinity;
	const deadline = JSON.parse(job.save_outcome).retryUntil;
	return Number.isSafeInteger(deadline) && deadline >= 0 ? deadline : 0;
}

/** A cached Poyo file URL lasts at most one day from the status observation.
 * A new read does not prove that the provider renewed a previous link. */
export function originalLinkExpiresAt(job: ImageJob, observedAt: number) {
	if (!Number.isSafeInteger(observedAt) || observedAt < 0) return 0;
	const end = resultExpiresAt(job);
	if (job.provider === "toapis") return Math.min(end ?? 0, originalRetryUntil(job));
	const linkEnd = observedAt + originalLinkLifetimeMs;
	return end !== null && Number.isSafeInteger(linkEnd)
		? Math.min(end, linkEnd, originalRetryUntil(job))
		: 0;
}

/** Guarded sets and layers keep the missing-position deadline. Other v4 jobs use stored expiry alone. */
export function saveExpiresAt(job: ImageJob & { binding?: string }) {
	if ((hasSetBinding(job) || hasLayerBinding(job)) && !isProductionOriginal(job.id))
		return linksExpireAt(job);
	return resultExpiresAt(job);
}
export function saveExpired(job: ImageJob, now: number) {
	const end = saveExpiresAt(job);
	return end !== null && end <= now;
}

export function productionDelivery(
	job: ImageJob,
	url: string | null,
	observedAt: number,
	now: number,
): OriginalDelivery | null {
	if (!url || !job.task_id) return null;
	const expiresAt = originalLinkExpiresAt(job, observedAt);
	if (now >= expiresAt) return null;
	return Object.freeze({
		jobId: job.id,
		taskId: job.task_id,
		observedAt,
		...(isSharedOriginal(job.id) && { expiresAt }),
		url,
		fallback: null,
	});
}
