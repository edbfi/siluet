import { sameContract } from "../review-signature";

export { sameContract } from "../review-signature";

import type { ImageJob } from "../../../db/image-job-store";
import { isTaskId } from "../../../providers/image-job";
import {
	isProductionH3,
	isProductionSeedream,
	isSharedOriginal,
	reviewIdV4,
	type reviewSigner,
} from "../review-signature";
import { matchesH3Review, productionH3, qualifiedH3 } from "./h3-delivery";
import type { qualifiedKlingImages } from "./kling-images-delivery";
import { earlierLayerPins, type qualifiedLayers } from "./layer-delivery";
import { earlierRevisions } from "./original-delivery";
import { productionSeedream, qualifiedSeedream } from "./seedream-delivery";
import { validSharedClaim } from "./shared-video-claim";

export type Claim = ImageJob & { binding?: string };
export type Signer = () => ReturnType<typeof reviewSigner>;

type OriginalProfile = NonNullable<
	ReturnType<
		| typeof qualifiedSeedream
		| typeof productionSeedream
		| typeof productionH3
		| typeof qualifiedH3
		| typeof qualifiedKlingImages
		| typeof qualifiedLayers
	>
>;

export function originalClaim(
	sign: Awaited<ReturnType<typeof reviewSigner>>,
	id: string,
	revision: number,
	binding: string,
	contract: OriginalProfile,
	taskId?: string,
) {
	const seal = sign("original-claim-v1", id, revision, binding, contract);
	return JSON.stringify({
		...contract,
		seal,
		...(taskId && { taskSeal: sign("original-task-v1", seal, taskId) }),
	});
}

// Compare complete signed bytes. Only Layerize changed more than the catalog revision.
export function matchesIssuedOriginal(
	job: Claim,
	sign: Awaited<ReturnType<Signer>>,
	profile: OriginalProfile,
) {
	const { id, revision, binding, contract, task_id } = job;
	if (!binding || !contract) return false;
	const matches = (issued: OriginalProfile) =>
		sameContract(
			contract,
			originalClaim(sign, id, revision, binding, issued, task_id ?? undefined),
		);
	if (matches(profile)) return true;
	return "evidence" in profile
		? earlierLayerPins.some((pins) => matches({ ...profile, ...pins }))
		: earlierRevisions.some((revision) => matches({ ...profile, revision }));
}

/** Authenticate an issued job without consulting today's catalog, key or trial limits.
 * Dispatch, draft membership and replay can also check an unacknowledged claim. */
export async function authenticSeedreamClaim(job: Claim, signer: Signer) {
	return isProductionSeedream(job.id) && matchesSingle(job, signer, productionSeedream());
}

// Accepted trial tickets replay without enabling the fixture guard. No delivery authority.
export function authenticTrialReplay(job: Claim, signer: Signer) {
	return reviewIdV4.test(job.id) && matchesSingle(job, signer, qualifiedSeedream());
}

export function authenticH3Claim(job: Claim, signer: Signer) {
	return isProductionH3(job.id) && matchesSingle(job, signer, productionH3());
}

export async function authenticProductionClaim(
	job: Claim,
	signer: Signer,
	purpose: "task" | "receipt" | "wallet" = "task",
) {
	if (isSharedOriginal(job.id)) return validSharedClaim(job, await signer(), purpose);
	if (isProductionH3(job.id)) return authenticH3Claim(job, signer);
	return isProductionSeedream(job.id) && authenticSeedreamClaim(job, signer);
}

export function authenticH3TrialReplay(job: Claim, signer: Signer) {
	return reviewIdV4.test(job.id) && matchesSingle(job, signer, qualifiedH3());
}

async function matchesSingle(
	job: Claim,
	signer: Signer,
	profile: ReturnType<typeof qualifiedSeedream | typeof qualifiedH3>,
) {
	const { binding, contract, task_id: task } = job;
	if (!binding || !/^original-v1:[0-9a-f]{64}$/.test(binding) || !contract) return false;
	const key = profile.operationKey;
	if (
		job.provider !== key.provider ||
		job.model !== key.model ||
		job.operation !== key.operation ||
		job.batch_id !== null ||
		job.slot !== null ||
		job.attempt !== null ||
		job.file_phase !== null ||
		job.file_references !== null ||
		job.business_id !== null ||
		(key.operation === "text-to-video"
			? !matchesH3Review(job.save_seconds, job.video_terms, profile.delivery.notice) ||
				job.file_owner !== null ||
				job.file_stop !== null ||
				job.file_stop_slot !== null ||
				job.file_other_slot !== null ||
				job.uncertain_from !== null ||
				job.uncertain_until !== null ||
				job.retry_state !== null ||
				job.transient_failure !== null
			: job.video_terms !== null || job.save_seconds !== null) ||
		(task === null
			? !["submitting", "unknown", "rejected"].includes(job.state)
			: !isTaskId(task) || !["waiting", "running", "completed", "failed"].includes(job.state))
	)
		return false;
	return matchesIssuedOriginal(job, await signer(), profile);
}
