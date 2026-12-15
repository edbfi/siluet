import type { ImageJob } from "../../db/image-job-store";
import { hasLayerBinding, hasSetBinding } from "../queue/contracts/original-set-binding";

/** Poyo.ai: "generated files stay accessible for 3 days" (task-management/status.md:653). */
export const poyoResultWindowMs = 3 * 86_400_000;

/** When a result's links stop working, if known: ToAPIs' expires_at, Poyo.ai's 3 days. */
export function linksExpireAt(
	job: Pick<ImageJob, "expires_at" | "provider" | "submission_recorded_at" | "created_at">,
) {
	if (job.expires_at !== null) return job.expires_at;
	const from = job.submission_recorded_at ?? job.created_at;
	return job.provider === "poyo" ? from + poyoResultWindowMs : null;
}

/** Qualified sets and layers use the same deadline as Retry missing positions.
 * Preserve the stored expiry alone for other and legacy delivery paths. */
export function saveExpiresAt(job: ImageJob & { binding?: string }) {
	return hasSetBinding(job) || hasLayerBinding(job) ? linksExpireAt(job) : job.expires_at;
}
export function saveExpired(job: ImageJob, now: number) {
	const end = saveExpiresAt(job);
	return end !== null && end <= now;
}
