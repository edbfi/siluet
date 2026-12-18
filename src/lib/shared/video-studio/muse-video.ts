import { parseReferenceUrl, referenceCap } from "../image-studio/references";
import type { PricedKey } from "../media-catalog/queue-row";

export const museVideoModel = "muse-video-2";

export function isMuseVideoGeneration(key: PricedKey) {
	return (
		key.provider === "poyo" &&
		key.route === "POST /api/generate/submit" &&
		key.model === museVideoModel &&
		(key.operation === "text-to-video" || key.operation === "reference-to-video")
	);
}

// Only these modes have zero billable source-video seconds. Reject even empty media
// fields from the other modes. The estimate can be made before the prompt is ready.
export function validMuseVideoMode(key: PricedKey, input: Readonly<Record<string, unknown>>) {
	if (!isMuseVideoGeneration(key)) return false;
	const references = key.operation === "reference-to-video";
	for (const field of Object.keys(input)) {
		if (
			!["prompt", "duration", "resolution", "aspect_ratio"].includes(field) &&
			!(references && field === "reference_image_urls")
		)
			return false;
	}
	if (!references) return true;
	const urls = input.reference_image_urls;
	if (!Array.isArray(urls) || !urls.length || urls.length > referenceCap) return false;
	for (const url of urls) {
		if (typeof url !== "string" || parseReferenceUrl(url)?.url !== url) return false;
	}
	return true;
}
