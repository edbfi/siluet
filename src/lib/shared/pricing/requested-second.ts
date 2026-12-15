import type { PricedKey } from "../media-catalog/queue-row";
import { creditUnits } from "./decimal";
import type { PricedRow } from "./derived-estimate";
import { hasKeys } from "./feed";
import { isRequestedSecondRate, type PoyoRate } from "./poyo-feed";

export function isRequestedSecondKey(key: PricedKey) {
	return (
		key.provider === "poyo" &&
		key.route === "POST /api/generate/submit" &&
		key.operation === "text-to-video" &&
		["magi-2", "kling-3.0-turbo/standard", "kling-3.0-turbo/pro"].includes(key.model)
	);
}

/** Only reviewed text requests bill the sent duration at a single flat rate. */
export function requestedSecondCredits(
	rate: PoyoRate,
	{ price, key, rateKey, fields }: PricedRow,
	input: Readonly<Record<string, unknown>>,
) {
	if (!isRequestedSecondKey(key)) return;
	if (
		!isRequestedSecondRate(rate) ||
		rateKey !== key.model ||
		!hasKeys(price, ["dims", "seconds"]) ||
		!Array.isArray(price.dims) ||
		price.dims.length !== 0 ||
		price.seconds !== "duration"
	)
		return "rate-unavailable";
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
		Object.keys(input).some(
			(wire) =>
				wire !== "prompt" &&
				!(wire === "enable_safety_checker" && key.model !== "magi-2" && input[wire] === false) &&
				!fields.some((f) => f.wire === wire),
		)
	)
		return "unsupported-input";
	return { credits: creditUnits(rate.credits) * BigInt(seconds), maximum: false };
}
