import { canonicalSize } from "./custom-size";

export const museImage2Max = 20;

// ToAPIs Muse Image 2, generation guide line 54. An exact size omits resolution.
export function musePixelTier(value: unknown) {
	const size = canonicalSize(value);
	if (size) return Math.max(size.width, size.height) <= 1536 ? "1K" : "2K";
}

export function isToapisMuseImage2(key: { provider?: unknown; model?: unknown }) {
	return key.provider === "toapis" && key.model === "muse-image-2";
}

export function isMuseImage2EditJob(job: {
	provider?: unknown;
	model?: unknown;
	operation?: unknown;
}) {
	return isToapisMuseImage2(job) && job.operation === "reference-image-edit";
}

export function isMuseImage2Edit(key: unknown) {
	return (
		!!key &&
		typeof key === "object" &&
		"provider" in key &&
		isMuseImage2EditJob(key) &&
		"route" in key &&
		key.route === "POST /v1/images/generations"
	);
}

// Preserve the two original keys for reading and replaying existing claims.
const operations = ["text-to-video", "image-reference-to-video"] as const;
const route = "POST /v1/videos/generations";

export function isMuseKey(key: unknown) {
	return (
		!!key &&
		typeof key === "object" &&
		"provider" in key &&
		key.provider === "toapis" &&
		"model" in key &&
		key.model === "muse-video" &&
		"route" in key &&
		key.route === route &&
		"operation" in key &&
		operations.some((operation) => operation === key.operation)
	);
}

export function isToapisMuseImage(model: unknown): model is "muse-image" | "muse-image-2" {
	return model === "muse-image" || model === "muse-image-2";
}
