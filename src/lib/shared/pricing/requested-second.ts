import type { PricedKey } from "../media-catalog/queue-row";
import { klingTurboStartTier, validKlingTurboStart } from "../video-studio/kling30-turbo";
import { isPoyoVideoModel } from "../video-studio/poyo-video";
import { creditUnits } from "./decimal";
import type { PricedRow } from "./derived-estimate";
import { hasKeys } from "./feed";
import { isRequestedSecondRate, type PoyoRate } from "./poyo-feed";

export const seedance26Model = "seedance-2.6";

export function isSeedance26Text(key: PricedKey) {
	return key.operation === "text-to-video" && isPoyoVideoModel(key, seedance26Model);
}

export function isRequestedSecondKey(key: PricedKey) {
	if (klingTurboStartTier(key)) return true;
	return (
		key.provider === "poyo" &&
		key.route === "POST /api/generate/submit" &&
		key.operation === "text-to-video" &&
		["magi-2", "kling-3.0-turbo/standard", "kling-3.0-turbo/pro"].includes(key.model)
	);
}

/** Each reviewed operation bills the sent duration at its own flat rate. */
export function requestedSecondCredits(
	rate: PoyoRate,
	{ price, key, rateKey, fields, frames }: PricedRow,
	input: Readonly<Record<string, unknown>>,
) {
	if (!isRequestedSecondKey(key)) return;
	const start = key.operation === "first-frame-to-video";
	if (
		!isRequestedSecondRate(rate) ||
		rateKey !== (start ? `${key.model}:${key.operation}` : key.model) ||
		!hasKeys(price, ["dims", "seconds"]) ||
		!Array.isArray(price.dims) ||
		price.dims.length !== 0 ||
		price.seconds !== "duration"
	)
		return "rate-unavailable";
	if (start) {
		if (
			rate.credits !== "17" ||
			frames?.length !== 1 ||
			frames[0]?.role !== "start" ||
			frames[0].wire !== "image_urls" ||
			frames[0].index !== 0
		)
			return "rate-unavailable";
		if (!validKlingTurboStart(input)) return "unsupported-input";
	}
	const seconds = input.duration;
	const field = fields.find((f) => f.wire === "duration");
	if (
		typeof seconds !== "number" ||
		!Number.isSafeInteger(seconds) ||
		field?.kind !== "integer" ||
		field.min === undefined ||
		field.max === undefined ||
		seconds < field.min ||
		seconds > field.max ||
		(!start &&
			Object.keys(input).some(
				(wire) =>
					wire !== "prompt" &&
					!(wire === "enable_safety_checker" && key.model !== "magi-2" && input[wire] === false) &&
					!fields.some((f) => f.wire === wire),
			))
	)
		return "unsupported-input";
	return { credits: creditUnits(rate.credits) * BigInt(seconds), maximum: false };
}
