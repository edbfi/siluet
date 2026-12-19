import { parseReferenceUrl, referenceCap } from "../image-studio/references";
import type { PricedKey } from "../media-catalog/queue-row";
import type { InventoryKey } from "../providers/inventory";

export const museVideoModel = "muse-video-2";

export function isMuseVideoGeneration(key: PricedKey | InventoryKey) {
	return (
		key.provider === "poyo" &&
		key.route === "POST /api/generate/submit" &&
		key.model === museVideoModel &&
		(key.operation === "text-to-video" ||
			key.operation === "first-frame-to-video" ||
			key.operation === "reference-to-video")
	);
}

export function isMuseVideoStart(key: PricedKey | InventoryKey) {
	return key.operation === "first-frame-to-video" && isMuseVideoGeneration(key);
}

// Only these modes have zero billable source-video seconds. Reject even empty media
// fields from the other modes. The estimate can be made before the prompt is ready.
export function validMuseVideoMode(key: PricedKey, input: Readonly<Record<string, unknown>>) {
	if (!isMuseVideoGeneration(key)) return false;
	const start = key.operation === "first-frame-to-video";
	const media = start
		? "image_urls"
		: key.operation === "reference-to-video"
			? "reference_image_urls"
			: null;
	const ratio = input.aspect_ratio;
	if (
		(!start || Object.hasOwn(input, "aspect_ratio")) &&
		(typeof ratio !== "string" || !["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].includes(ratio))
	)
		return false;
	for (const field of Object.keys(input)) {
		if (!["prompt", "duration", "resolution", "aspect_ratio"].includes(field) && field !== media)
			return false;
	}
	if (!media) return true;
	const urls = input[media];
	if (!Array.isArray(urls) || !urls.length || urls.length > (start ? 1 : referenceCap))
		return false;
	for (const url of urls) {
		if (
			typeof url !== "string" ||
			(start && !url.isWellFormed()) ||
			parseReferenceUrl(url)?.url !== url
		)
			return false;
	}
	return true;
}
