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

export const klingO3Pair = { ...kling30Pair, model: "kling-o3/standard" } as const;

export const klingO3Start = { ...klingO3Pair, operation: "first-frame-to-video" } as const;
export const klingO3StartRate = `${klingO3Start.model}:${klingO3Start.operation}`;
export const klingO3StartTier = (key: PricedKey) =>
	isPoyoVideoModel(key, klingO3Start.model) && key.operation === klingO3Start.operation
		? "720p"
		: null;

export const klingO3PairTier = (key: PricedKey) =>
	isPoyoVideoModel(key, klingO3Pair.model) && key.operation === operation ? "720p" : null;

// G8c: Standard fixes this approximate tier. Never send it as a resolution.
export const kling30PairTier = (key: PricedKey) =>
	isPoyoVideoModel(key, model) && key.operation === operation ? "720p" : null;

export const klingStandardPairTier = (key: PricedKey) =>
	kling30PairTier(key) ?? klingO3PairTier(key);

export const klingO3PairRate = `${klingO3Pair.model}:${operation}`;
export const kling30PairRate = `${model}:${operation}`;

type ShotRow = Pick<QueueRow, "fixed" | "frames" | "rateKey" | "price"> & {
	readonly key: PricedKey;
};

export function klingStandardShotBinding(row: ShotRow) {
	const single = klingO3StartTier(row.key);
	if (!single && !klingStandardPairTier(row.key)) return false;
	const rate = single
		? klingO3StartRate
		: row.key.model === klingO3Pair.model
			? klingO3PairRate
			: kling30PairRate;
	const { frames, price, fixed } = row;
	return (
		rate === row.rateKey &&
		hasKeys(price, ["dims", "seconds"]) &&
		price.seconds === "duration" &&
		Array.isArray(price.dims) &&
		price.dims.length === 1 &&
		price.dims[0] === "sound" &&
		hasKeys(fixed, ["multi_shots"]) &&
		fixed.multi_shots === false &&
		frames?.length === (single ? 1 : 2) &&
		frames[0]?.role === "start" &&
		(single ? frames[0].wire === "image_urls" && frames[0].index === 0 : frames[1]?.role === "end")
	);
}

// Both public links and file-slot placeholders are estimated before dispatch.
export function validKlingStandardShot(input: Readonly<Record<string, unknown>>, count: 1 | 2) {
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
		urls.length === count &&
		(count === 1 ? [0] : [0, 1]).every(
			(i) =>
				typeof urls[i] === "string" &&
				urls[i].isWellFormed() &&
				(urls[i] === slotPlaceholder(i + 1) || isPublicReferenceUrl(urls[i])),
		)
	);
}
