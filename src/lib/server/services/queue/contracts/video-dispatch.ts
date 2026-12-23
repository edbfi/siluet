import { sql } from "drizzle-orm";
import type { ImageJob } from "../../../db/image-job-store";
import type { InstallationTransaction } from "../../../db/installation";
import { availableReviewSignerIn } from "../../../db/review-signature";
import type { CaptureBudget } from "../../gallery/capture";
import { isProductionH3, isSharedOriginal } from "../review-signature";
import type { VideoTarget } from "../video";
import { hasOriginalClaim, permitsTrialDispatch } from "./original-claim";
import { keepsSeal } from "./sealed-input";
import { sharedClosed, sharedVersion } from "./shared-video-binding";
import { validSharedClaim } from "./shared-video-claim";
import { authenticH3Claim, type Signer } from "./single-claim";

type DispatchJob = ImageJob & {
	binding: string;
	accepted_unknown: number;
	dispatch_started_at: number | null;
};

// Covers the actual request and key in memory. Persist only the accepted binding and quote.
export function videoDispatchProof(
	sign: Awaited<ReturnType<Signer>>,
	job: Pick<DispatchJob, "id" | "revision" | "binding" | "quote" | "accepted_unknown">,
	key: string,
	target: VideoTarget,
) {
	return sign(
		"h3-max-dispatch-v1",
		job.id,
		job.revision,
		job.binding,
		job.quote,
		job.accepted_unknown,
		key,
		target,
	);
}

// Reserve every Pro 1080p operation before the unsigned dispatch shortcut.
// Only a standalone text request can match the signed v6 claim. Even a
// single job in the draft queue needs separate dispatch checks.
export function isSeedanceTrialTarget(target: VideoTarget) {
	return (
		target.provider === "poyo" &&
		target.body.model === "seedance-1.0-pro" &&
		target.body.input.resolution === "1080p"
	);
}

export function videoDispatchCheck(
	id: string,
	key: string,
	target: VideoTarget,
	started: number,
	limits?: CaptureBudget,
	proof?: string,
) {
	// `sealed` also checks the seal of what the job sends. Never ask for it after the send.
	return async (tx: Pick<InstallationTransaction, "get">, sealed = false) => {
		const job = await tx.get<DispatchJob>(sql`SELECT * FROM image_job WHERE id=${id}`);
		if (!job || job.provider !== target.provider || sharedClosed(job)) return false;
		const trial = isSeedanceTrialTarget(target);
		if (trial !== (isSharedOriginal(id) && sharedVersion(job.binding) === 6)) return false;
		if (
			trial &&
			(job.batch_id !== null || (await tx.get(sql`SELECT 1 FROM draft_member WHERE job_id=${id}`)))
		)
			return false;
		if (!hasOriginalClaim(job)) return !proof && (!sealed || keepsSeal(tx, job));
		if (
			(!isSharedOriginal(id) && target.provider !== "poyo") ||
			job.video_terms === null ||
			job.task_id !== null ||
			job.state !== "submitting" ||
			job.dispatch_started_at !== started ||
			job.submission_recorded_at !== null
		)
			return false;
		const sign = await availableReviewSignerIn(tx);
		if (!sign) return false;
		if (isSharedOriginal(id)) return validSharedClaim(job, sign, { target, key, proof });
		if (!isProductionH3(id)) return !proof && permitsTrialDispatch(job, limits, async () => sign);
		return (
			proof === videoDispatchProof(sign, job, key, target) &&
			authenticH3Claim(job, async () => sign)
		);
	};
}
