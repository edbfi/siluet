import { isDeepStrictEqual } from "node:util";
import { galleryProfile } from "../../../../shared/gallery/limits";
import { queueRevision } from "../../../../shared/media-catalog/image-queue";
import { videoByteLimit } from "../../../../shared/video-studio/frame-limits";
import type { CaptureBudget } from "../../gallery/capture";
import { imageJobTerms } from "../contract";
import type { LiveRequest } from "../request";
import {
	capture,
	MiB,
	originalDelivery,
	qualifiedBudget,
	qualifiedRevision,
} from "./original-delivery";

export const seedreamCapture = capture;
export const seedreamIssuer = "seedream-production-v1";
const submit = "POST https://api.poyo.ai/api/generate/submit";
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

export const seedreamPreview = Object.freeze({
	...preview,
	headersMs: capture.headersMs,
	totalMs: capture.totalMs,
});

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
		live.input.provider !== key.provider ||
		live.input.operation !== "generate" ||
		live.input.model !== key.model ||
		`${live.request.method} ${live.request.url}` !== submit ||
		!isDeepStrictEqual(live.entry.key, key) ||
		!isDeepStrictEqual(imageJobTerms(key, null, settings.output_format), imageProfile()) ||
		!isDeepStrictEqual(live.request.body, {
			model: key.model,
			input: { prompt: live.input.prompt, ...settings },
		})
	)
		return;
	return qualifiedSeedream();
}

function delivery() {
	return originalDelivery(
		"seedream-original-v1",
		settings,
		preview,
		"2K square PNG",
		`image up to ${preview.bytes / MiB} MiB and ${preview.pngPixels / 1_000_000} megapixels`,
	);
}

// Pin the historical bytes independently of current catalog and adapter lookups.
function imageProfile() {
	return {
		v: 1,
		operationKey: key,
		revision: qualifiedRevision,
		rowDigest: null,
		adapter: "poyo-image-v1",
		statusRoute: "GET /api/generate/status/{task_id}",
		result: { envelope: "poyo-image-v1", responseModel: "none" },
		formats: { sent: "png", expected: "image/png" },
	};
}

export function qualifiedSeedream() {
	return { ...imageProfile(), delivery: delivery() };
}

export function productionSeedream() {
	const profile = delivery();
	return {
		...imageProfile(),
		issuer: seedreamIssuer,
		submit,
		delivery: {
			...profile,
			notice:
				profile.notice +
				" During export, also allow 64 MiB for a video plus space for other saves and uploads in progress.",
		},
	};
}

export function productionSeedreamContract(live: LiveRequest) {
	if (videoByteLimit !== 64 * MiB || !seedreamDeliveryContract(live, seedreamCapture)) return;
	return productionSeedream();
}
