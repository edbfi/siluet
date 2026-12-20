import { isPublicReferenceUrl, slotPlaceholder } from "../image-studio/file-edit";
import type { PricedKey, QueueRow } from "../media-catalog/queue-row";
import { hasKeys } from "../pricing/feed";
import { isPoyoVideoModel } from "./poyo-video";

const model = "kling-3.0/standard";
const operation = "first-and-last-frame-to-video";
export const kling30Pair = {
	provider: "poyo",
	model,
	route: "POST /api/generate/submit",
	operation,
} as const;

// G8c: Standard fixes this approximate tier. Never send it as a resolution.
export const kling30PairTier = (key: PricedKey) =>
	isPoyoVideoModel(key, model) && key.operation === operation ? "720p" : null;

export const kling30PairRate = `${model}:${operation}`;

export function kling30PairBinding(row: Pick<QueueRow, "fixed" | "frames" | "rateKey" | "price">) {
	const { frames, price, fixed } = row;
	return (
		kling30PairRate === row.rateKey &&
		hasKeys(price, ["dims", "seconds"]) &&
		price.seconds === "duration" &&
		Array.isArray(price.dims) &&
		price.dims.length === 1 &&
		price.dims[0] === "sound" &&
		hasKeys(fixed, ["multi_shots"]) &&
		fixed.multi_shots === false &&
		frames?.length === 2 &&
		frames[0]?.role === "start" &&
		frames[1]?.role === "end"
	);
}

// Both public links and file-slot placeholders are estimated before dispatch.
export function validKling30Pair(input: Readonly<Record<string, unknown>>) {
	if (
		!hasKeys(input, [
			"prompt",
			"sound",
			"duration",
			"multi_shots",
			"image_urls",
			"enable_safety_checker",
		])
	)
		return false;
	const { prompt, duration, image_urls: urls } = input;
	return (
		typeof prompt === "string" &&
		prompt.length > 0 &&
		prompt.length <= 5000 &&
		prompt === prompt.trim() &&
		prompt.isWellFormed() &&
		Array.from(prompt).length <= 2500 &&
		typeof input.sound === "boolean" &&
		typeof duration === "number" &&
		Number.isInteger(duration) &&
		duration >= 3 &&
		duration <= 15 &&
		input.multi_shots === false &&
		input.enable_safety_checker === false &&
		Array.isArray(urls) &&
		urls.length === 2 &&
		[0, 1].every(
			(i) =>
				typeof urls[i] === "string" &&
				urls[i].isWellFormed() &&
				(urls[i] === slotPlaceholder(i + 1) || isPublicReferenceUrl(urls[i])),
		)
	);
}
