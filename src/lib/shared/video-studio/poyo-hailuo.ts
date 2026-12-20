import type { PricedKey, QueueRow } from "../media-catalog/queue-row";
import { hasKeys } from "../pricing/feed";
import { isPoyoVideoModel } from "./poyo-video";

export const hailuo23Model = "hailuo-2.3";

export function isPoyoHailuoText(key: PricedKey) {
	return isPoyoVideoModel(key, hailuo23Model) && key.operation === "text-to-video";
}

export function hailuoPriceBinding(row: Pick<QueueRow, "rateKey" | "price">) {
	return (
		row.rateKey === hailuo23Model &&
		hasKeys(row.price, ["dims"]) &&
		Array.isArray(row.price.dims) &&
		row.price.dims.length === 2 &&
		row.price.dims[0] === "resolution" &&
		row.price.dims[1] === "duration"
	);
}

// The OpenAPI description limits 1080p to six seconds. Neither input schema
// encodes this, and a broader price table must never enable another request.
export function validHailuoText(input: Readonly<Record<string, unknown>>) {
	const { prompt, resolution, duration } = input;
	return (
		hasKeys(input, [
			"prompt",
			"resolution",
			"duration",
			"prompt_optimizer",
			"enable_safety_checker",
		]) &&
		typeof prompt === "string" &&
		prompt.length > 0 &&
		prompt.length <= 10000 &&
		prompt === prompt.trim() &&
		prompt.isWellFormed() &&
		Array.from(prompt).length <= 5000 &&
		typeof input.prompt_optimizer === "boolean" &&
		input.enable_safety_checker === false &&
		((resolution === "768p" && (duration === 6 || duration === 10)) ||
			(resolution === "1080p" && duration === 6))
	);
}
