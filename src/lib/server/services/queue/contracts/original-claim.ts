import { timingSafeEqual } from "node:crypto";
import { type ImageJob, isVideoJob } from "../../../db/image-job-store";
import type { CaptureBudget } from "../../gallery/capture";
import { contractSetSave } from "../contract";
import type { reviewSigner } from "../review-signature";
import { compatibleH3, matchesH3Review, qualifiedH3 } from "./h3-delivery";
import { compatibleKlingImages, qualifiedKlingImages } from "./kling-images-delivery";
import { hasSetBinding, originalSetPrefix } from "./original-set-binding";
import { compatibleSeedream, qualifiedSeedream } from "./seedream-delivery";

export function originalClaim(
	sign: Awaited<ReturnType<typeof reviewSigner>>,
	id: string,
	revision: number,
	binding: string,
	contract: NonNullable<
		ReturnType<typeof qualifiedSeedream | typeof qualifiedH3 | typeof qualifiedKlingImages>
	>,
	taskId?: string,
) {
	const seal = sign("original-claim-v1", id, revision, binding, contract);
	return JSON.stringify({
		...contract,
		seal,
		...(taskId && { taskSeal: sign("original-task-v1", seal, taskId) }),
	});
}

// A missing or stripped contract must not look like a legacy measurement job.
const singlePrefix = "original-v1:";
export const originalBinding = (binding: string) => singlePrefix + binding;
export const originalSetBinding = (binding: string) => originalSetPrefix + binding;

type Claim = ImageJob & { binding?: string };

/** A changed binding or stripped contract alone must never select legacy Save. */
export function hasOriginalClaim(job: Claim) {
	if (job.binding?.startsWith("original-")) return true;
	if (!job.contract) return false;
	try {
		return Object.hasOwn(JSON.parse(job.contract), "delivery");
	} catch {
		return false;
	}
}

/** The offline guard still measures unrelated paths. A qualified claim
 * needs the persisted profile, authenticated without the provider credential. */
export async function permitsCapture(
	job: Claim,
	limits: CaptureBudget | undefined,
	signer: () => ReturnType<typeof reviewSigner>,
) {
	const { binding, contract } = job;
	const set = hasSetBinding(job);
	const prefix = set ? originalSetPrefix : singlePrefix;
	if (
		!contract ||
		!binding?.startsWith(prefix) ||
		!/^[0-9a-f]{64}$/.test(binding.slice(prefix.length)) ||
		job.business_id !== null ||
		job.batch_id !== null ||
		job.file_phase !== null ||
		!job.task_id
	)
		return false;
	// Reconstruct from the qualified pin, even after a later catalog refresh.
	const video = isVideoJob(job);
	const profile = set
		? compatibleKlingImages(limits) && qualifiedKlingImages(contractSetSave(contract)?.count)
		: video
			? compatibleH3(limits) && qualifiedH3()
			: compatibleSeedream(limits) && qualifiedSeedream();
	if (!profile) return false;
	const key = profile.operationKey;
	if (
		job.provider !== key.provider ||
		(set && (job.save_seconds !== null || job.video_terms !== null)) ||
		job.model !== key.model ||
		job.operation !== key.operation ||
		(video && !matchesH3Review(job.save_seconds, job.video_terms, profile.delivery.notice))
	)
		return false;
	const expected = Buffer.from(
		originalClaim(await signer(), job.id, job.revision, binding, profile, job.task_id),
	);
	const stored = Buffer.from(contract);
	return stored.length === expected.length && timingSafeEqual(stored, expected);
}
