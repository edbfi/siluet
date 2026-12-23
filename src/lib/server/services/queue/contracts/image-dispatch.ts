import { sql } from "drizzle-orm";
import type { ProviderId } from "../../../../shared/providers/connections";
import type { ImageJob } from "../../../db/image-job-store";
import type { InstallationTransaction } from "../../../db/installation";
import { availableReviewSignerIn, type reviewSignerIn } from "../../../db/review-signature";
import type { ReviewedImageRequest } from "../../../providers/image-job";
import type { CaptureBudget } from "../../gallery/capture";
import {
	authenticSeedreamClaim,
	hasOriginalClaim,
	isProductionSeedream,
	permitsTrialDispatch,
} from "./original-claim";
import { sharedClosed } from "./shared-video-binding";

type Sign = Awaited<ReturnType<typeof reviewSignerIn>>;
type DispatchJob = ImageJob & {
	binding: string;
	accepted_unknown: number;
	dispatch_started_at: number | null;
};

// Transient proof links the exact wire request and already decrypted key to the accepted
// job. Neither travels through the browser or durable storage.
export function dispatchProof(
	sign: Sign,
	job: Pick<DispatchJob, "id" | "revision" | "binding" | "quote" | "accepted_unknown">,
	key: string,
	request: ReviewedImageRequest,
) {
	return sign(
		"seedream-dispatch-v1",
		job.id,
		job.revision,
		job.binding,
		job.quote,
		job.accepted_unknown,
		key,
		request,
	);
}

export function imageDispatchCheck(
	id: string,
	provider: ProviderId,
	key: string,
	request: ReviewedImageRequest,
	started: number,
	limits: CaptureBudget | undefined,
	proof?: string,
) {
	return async (tx: InstallationTransaction) => {
		const job = await tx.get<DispatchJob>(sql`SELECT * FROM image_job WHERE id=${id}`);
		if (!job || job.provider !== provider || sharedClosed(job)) return false;
		if (!hasOriginalClaim(job)) return !proof;
		if (
			job.dispatch_started_at !== started ||
			job.state !== "submitting" ||
			job.submission_recorded_at !== null ||
			job.task_id !== null
		)
			return false;
		const sign = await availableReviewSignerIn(tx);
		if (!sign) return false;
		if (!isProductionSeedream(id))
			return !proof && permitsTrialDispatch(job, limits, async () => sign);
		if (!proof) return false;
		return (
			proof === dispatchProof(sign, job, key, request) &&
			authenticSeedreamClaim(job, async () => sign)
		);
	};
}
