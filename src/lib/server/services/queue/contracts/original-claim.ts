import { timingSafeEqual } from "node:crypto";
import { type ImageJob, isVideoJob } from "../../../db/image-job-store";
import type { CaptureBudget } from "../../gallery/capture";
import { contractSetSave } from "../contract";
import { contractPositionedSave } from "../positioned-contract";
import { reviewIdV4, type reviewSigner } from "../review-signature";
import { compatibleH3, matchesH3Review, qualifiedH3 } from "./h3-delivery";
import { compatibleKlingImages, qualifiedKlingImages } from "./kling-images-delivery";
import { qualifiedLayers } from "./layer-delivery";
import { qualifiedBudget } from "./original-delivery";
import {
	hasLayerBinding,
	hasSetBinding,
	originalLayerPrefix,
	originalSetPrefix,
} from "./original-set-binding";
import { compatibleSeedream, qualifiedSeedream } from "./seedream-delivery";

export function originalClaim(
	sign: Awaited<ReturnType<typeof reviewSigner>>,
	id: string,
	revision: number,
	binding: string,
	contract: NonNullable<
		ReturnType<
			| typeof qualifiedSeedream
			| typeof qualifiedH3
			| typeof qualifiedKlingImages
			| typeof qualifiedLayers
		>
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

export const originalLayerBinding = (binding: string) => originalLayerPrefix + binding;

type Claim = ImageJob & { binding?: string };

// A stable ID still marks a stripped claim. Match originalClaimSql in db/set-retry.ts.
const reservedId = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Turso json_valid rejects more than 500 nested containers. Count outside strings
 * in the source so a duplicate key cannot hide a deep value after JSON.parse. */
function beyondJsonLimit(source: string) {
	const limit = 500;
	if (source.length <= 2 * limit) return false;
	let depth = 0;
	let quoted = false;
	for (let i = 0; i < source.length; i++) {
		const c = source[i];
		if (c === '"') quoted = !quoted;
		else if (quoted) {
			if (c === "\\") i++;
		} else if (c === "[" || c === "{") {
			if (++depth > limit) return true;
		} else if (c === "]" || c === "}") depth--;
	}
	return false;
}

export function hasOriginalClaim({
	id,
	binding,
	contract,
}: Pick<Claim, "id" | "binding" | "contract">) {
	if (reservedId.test(id) || binding?.startsWith("original-")) return true;
	if (contract === null) return false;
	try {
		const parsed = JSON.parse(contract);
		return (parsed !== null && Object.hasOwn(parsed, "delivery")) || beyondJsonLimit(contract);
	} catch {
		return true;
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
	const layer = hasLayerBinding(job);
	const prefix = layer ? originalLayerPrefix : set ? originalSetPrefix : singlePrefix;
	if (
		!reviewIdV4.test(job.id) ||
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
	const profile = layer
		? qualifiedBudget(limits) && qualifiedLayers()
		: set
			? compatibleKlingImages(limits) && qualifiedKlingImages(contractSetSave(contract)?.count)
			: video
				? compatibleH3(limits) && qualifiedH3()
				: compatibleSeedream(limits) && qualifiedSeedream();
	if (!profile) return false;
	const key = profile.operationKey;
	if (
		job.provider !== key.provider ||
		((set || layer) && (job.save_seconds !== null || job.video_terms !== null)) ||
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

// Reading a versioned legacy profile is separate from authorizing a sealed one.
// Never fall back to the legacy reader for a damaged or unrecognized claim.
export type CapturePermission = (job: ImageJob) => Promise<boolean>;
export async function permittedLayerSave(job: ImageJob, permits?: CapturePermission) {
	if (!hasOriginalClaim(job)) return contractPositionedSave(job.contract, job);
	return hasLayerBinding(job) && (await permits?.(job)) ? qualifiedLayers().save : null;
}
