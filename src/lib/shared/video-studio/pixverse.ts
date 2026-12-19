import { parseReferenceUrl, referenceCap } from "../image-studio/references";
import type { PricedKey } from "../media-catalog/queue-row";

import type { InventoryKey } from "../providers/inventory";

export const pixverseModel = "pixverse-v7";

export function isPixverseV7(key: PricedKey | InventoryKey) {
	return (
		key.model === pixverseModel &&
		key.provider === "poyo" &&
		key.route === "POST /api/generate/submit" &&
		(key.operation === "text-to-video" ||
			key.operation === "first-frame-to-video" ||
			key.operation === "reference-to-video")
	);
}

// Manual lines 44 and 87. Require one spaced mention per image. Additional
// mentions can take punctuation, as in the provider's mixed-media example.
export function pixverseTagProblem(prompt: string, count: number) {
	const seen = new Set<number>();
	for (const match of prompt.matchAll(
		/(?<![\p{L}\p{N}_])@(image|video|audio)([0-9]+)(?![\p{L}\p{N}_])/giu,
	)) {
		const slot = Number(match[2]);
		if (match[1] !== "image" || match[2].startsWith("0") || slot > count)
			return "Use lowercase @image tags numbered from 1 to the number of images.";
		if (prompt[match.index + match[0].length] === " ") seen.add(slot);
	}
	for (let slot = 1; slot <= count; slot++)
		if (!seen.has(slot)) return `Use @image${slot} followed by a space and text.`;
	return null;
}

// A video reference changes the price. Admit only complete generation requests,
// including when an estimate is requested independently of Queue.
export function validPixverseMode(key: PricedKey, input: Readonly<Record<string, unknown>>) {
	if (!isPixverseV7(key)) return false;
	const start = key.operation === "first-frame-to-video";
	const refs = key.operation === "reference-to-video";
	const { prompt, resolution, duration, aspect_ratio: ratio } = input;
	if (
		typeof input.generate_audio !== "boolean" ||
		typeof duration !== "number" ||
		!Number.isInteger(duration) ||
		duration < 3 ||
		duration > 60 ||
		!(resolution === "480p" || resolution === "720p" || (!start && resolution === "1080p")) ||
		(!start &&
			(typeof ratio !== "string" ||
				!["16:9", "9:16", "4:3", "3:4", "1:1", "3:2", "2:3", "21:9"].includes(ratio) ||
				(resolution === "1080p" && ratio === "21:9")))
	)
		return false;
	if (
		(!start || Object.hasOwn(input, "prompt")) &&
		(typeof prompt !== "string" || !prompt.trim() || [...prompt].length > 20_000)
	)
		return false;
	for (const field of Object.keys(input)) {
		if (
			!["prompt", "resolution", "duration", "generate_audio"].includes(field) &&
			!(start ? field === "image_urls" : field === "aspect_ratio") &&
			!(refs && field === "reference_image_urls")
		)
			return false;
	}
	if (!start && !refs) return true;
	const urls = start ? input.image_urls : input.reference_image_urls;
	if (!Array.isArray(urls) || !urls.length || urls.length > (start ? 1 : referenceCap))
		return false;
	for (const url of urls)
		if (typeof url !== "string" || parseReferenceUrl(url)?.url !== url) return false;
	return start || (typeof prompt === "string" && !pixverseTagProblem(prompt.trim(), urls.length));
}
