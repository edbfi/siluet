import { isDeepStrictEqual } from "node:util";
import { galleryProfile } from "../../../../shared/gallery/limits";
import { queueRevision } from "../../../../shared/media-catalog/image-queue";
import type { CaptureBudget } from "../../gallery/capture";
import { imageJobTerms } from "../contract";
import type { LiveRequest } from "../request";
import { MiB, originalDelivery, qualifiedBudget, qualifiedRevision } from "./original-delivery";

const key = {
	provider: "poyo",
	model: "seedream-5.5",
	route: "POST /api/generate/submit",
	operation: "text-to-image",
} as const;
const settings = {
	size: "1:1",
	resolution: "2K",
	background: "auto",
	output_format: "png",
	enable_safety_checker: false,
} as const;

// These are part of seedream-original-v1, even when shared Gallery defaults change.
const preview = {
	pixels: 20_000_000,
	verificationPixels: 25_000_000,
	pngPixels: 20_000_000,
	pngVerificationPixels: 25_000_000,
	edge: 16_384,
	bytes: 80 * MiB,
	verifySeconds: 5,
};

export function compatibleSeedream(limits?: CaptureBudget) {
	const {
		headersMs: _headers,
		totalMs: _total,
		...profile
	} = galleryProfile(key.provider, key.model, key.operation);
	return isDeepStrictEqual(preview, profile) && qualifiedBudget(limits);
}

/** Only the prompt varies in the qualified request. It stays out of the stored contract. */
export function seedreamDeliveryContract(live: LiveRequest, limits: CaptureBudget) {
	if (
		queueRevision !== qualifiedRevision ||
		live.count !== 1 ||
		live.retryLimit !== 0 ||
		!compatibleSeedream(limits) ||
		!isDeepStrictEqual(live.entry.key, key) ||
		!isDeepStrictEqual(live.request.body, {
			model: key.model,
			input: { prompt: live.input.prompt, ...settings },
		})
	)
		return;
	return qualifiedSeedream();
}

export function qualifiedSeedream() {
	return {
		...imageJobTerms(key, null, settings.output_format),
		revision: qualifiedRevision,
		delivery: originalDelivery(
			"seedream-original-v1",
			settings,
			preview,
			"2K square PNG",
			`image up to ${preview.bytes / MiB} MiB and ${preview.pngPixels / 1_000_000} megapixels`,
		),
	};
}
