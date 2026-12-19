import { parseReferenceUrl } from "../image-studio/references";
import type { PricedKey } from "../media-catalog/queue-row";
import type { InventoryKey } from "../providers/inventory";

export const kling45Model = "kling-4.5-preview";

export function isKling45(key: PricedKey | InventoryKey) {
	return (
		key.model === kling45Model &&
		key.provider === "poyo" &&
		key.route === "POST /api/generate/submit" &&
		(key.operation === "text-to-video" ||
			key.operation === "first-frame-to-video" ||
			key.operation === "first-and-last-frame-to-video")
	);
}

// Draft upgrades are a separate operation. Never quote a generation rate for one.
export function validKling45Mode(key: PricedKey, input: Readonly<Record<string, unknown>>) {
	if (!isKling45(key)) return false;
	const text = key.operation === "text-to-video";
	const { prompt, duration, resolution, aspect_ratio: ratio } = input;
	if (
		typeof duration !== "number" ||
		!Number.isInteger(duration) ||
		duration < 3 ||
		duration > 45 ||
		!(resolution === "480p" || (text && resolution === "1080p"))
	)
		return false;
	if (
		(text || Object.hasOwn(input, "prompt")) &&
		(typeof prompt !== "string" ||
			!prompt.trim() ||
			!prompt.isWellFormed() ||
			[...prompt].length > 52_000)
	)
		return false;
	for (const field of Object.keys(input)) {
		if (!["prompt", "resolution", "duration", text ? "aspect_ratio" : "image_urls"].includes(field))
			return false;
	}
	if (text)
		return (
			typeof ratio === "string" &&
			(["16:9", "9:16", "1:1", "4:3", "3:4"].includes(ratio) ||
				(ratio === "21:9" && resolution === "480p"))
		);
	const urls = input.image_urls;
	if (!Array.isArray(urls) || urls.length !== (key.operation === "first-frame-to-video" ? 1 : 2))
		return false;
	for (const url of urls)
		if (typeof url !== "string" || !url.isWellFormed() || parseReferenceUrl(url)?.url !== url)
			return false;
	return true;
}
