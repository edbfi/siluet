import { isDeepStrictEqual } from "node:util";
import { largeProfile } from "../../../../shared/gallery/limits";
import type { ImageTemplate } from "../../../../shared/image-studio/derived-request";
import { queueRevision } from "../../../../shared/media-catalog/image-queue";
import { type ReviewManualPins, reviewManualTerms } from "../../../providers/poyo/review-manuals";
import type { CaptureBudget } from "../../gallery/capture";
import { imageJobTerms } from "../contract";
import type { DerivedLiveRequest } from "../derived";
import { MiB, originalDelivery, qualifiedBudget, qualifiedRevision } from "./original-delivery";

const key = {
	provider: "poyo",
	model: "kling-4.0-image",
	route: "POST /api/generate/submit",
	operation: "text-to-image",
} as const;
const manual = "7231163a89a4e449de52dcb3230b5d4de7b9f205d901d58a25ce7d5a8c87fbe7";
const rowDigest = "94c9c011fc2498606ee37df16259fbd5f012df528b377d4ee1e9169fee95c613";
const settings = (n: 2 | 3) => ({ resolution: "8K", size: "1:1", enable_sequential: false, n });

// Keep v1 independent of later changes to the shared 8K preview profile.
const preview = Object.freeze({
	pixels: 20_000_000,
	verificationPixels: 25_000_000,
	pngPixels: 67_108_864,
	pngVerificationPixels: 83_886_080,
	edge: 16_384,
	bytes: 257 * MiB,
	verifySeconds: 13,
});
export function compatibleKlingImages(limits?: CaptureBudget) {
	const { headersMs: _headers, totalMs: _total, ...profile } = largeProfile;
	return isDeepStrictEqual(preview, profile) && qualifiedBudget(limits);
}

/** The offline set journey covers these two independent counts, never series or edits. */
export function klingImagesDeliveryContract(
	live: DerivedLiveRequest,
	request: ImageTemplate,
	limits: CaptureBudget,
	pins?: ReviewManualPins,
) {
	if (
		queueRevision !== qualifiedRevision ||
		live.count !== 1 ||
		live.retryLimit !== 0 ||
		live.row?.contract !== rowDigest ||
		!isDeepStrictEqual(live.key, key) ||
		!isDeepStrictEqual(reviewManualTerms(key, pins), [manual]) ||
		!compatibleKlingImages(limits) ||
		request.url !== "https://api.poyo.ai/api/generate/submit"
	)
		return;
	const { n, prompt } = request.body.input;
	if (
		(n !== 2 && n !== 3) ||
		typeof prompt !== "string" ||
		!isDeepStrictEqual(request.body, { model: key.model, input: { prompt, ...settings(n) } })
	)
		return;
	return qualifiedKlingImages(n);
}

export function qualifiedKlingImages(n: number | undefined) {
	if (n !== 2 && n !== 3) return;

	return {
		...imageJobTerms(key, rowDigest, undefined, undefined, n),
		revision: qualifiedRevision,
		manual,
		delivery: originalDelivery(
			"kling-images-original-v1",
			settings(n),
			preview,
			"independent 8K square PNGs",
			`image up to ${preview.bytes / MiB} MiB and ${preview.edge} pixels per edge. PNG previews allow up to ${preview.pngPixels.toLocaleString("en-US")} pixels. JPEG and still WebP previews allow up to ${preview.pixels / 1_000_000} megapixels`,
			n,
		),
	};
}
