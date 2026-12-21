import { isPublicReferenceUrl, slotPlaceholder } from "../image-studio/file-edit";
import type { PricedKey, QueueRow } from "../media-catalog/queue-row";
import { hasKeys } from "../pricing/feed";
import { isPoyoVideoModel } from "./poyo-video";

export const hailuo23Model = "hailuo-2.3";

export function isPoyoHailuoText(key: PricedKey) {
	return isPoyoVideoModel(key, hailuo23Model) && key.operation === "text-to-video";
}

export function isPoyoHailuoStart(key: PricedKey) {
	return isPoyoVideoModel(key, hailuo23Model) && key.operation === "first-frame-to-video";
}

export function isPoyoHailuo(key: PricedKey) {
	return isPoyoHailuoText(key) || isPoyoHailuoStart(key);
}

export function hailuoPriceBinding(
	row: Pick<QueueRow, "rateKey" | "price" | "frames"> & { readonly key: PricedKey },
) {
	const { key, frames } = row;
	if (isPoyoHailuoStart(key)) {
		if (
			row.rateKey !== `${hailuo23Model}:first-frame-to-video` ||
			frames?.length !== 1 ||
			frames[0]?.role !== "start" ||
			frames[0].wire !== "start_image_url" ||
			frames[0].index !== undefined
		)
			return false;
	} else if (!isPoyoHailuoText(key) || row.rateKey !== hailuo23Model || frames !== undefined)
		return false;
	return (
		hasKeys(row.price, ["dims"]) &&
		Array.isArray(row.price.dims) &&
		row.price.dims.length === 2 &&
		row.price.dims[0] === "resolution" &&
		row.price.dims[1] === "duration"
	);
}

const textFields = [
	"prompt",
	"duration",
	"prompt_optimizer",
	"resolution",
	"enable_safety_checker",
];

function validOptions(input: Readonly<Record<string, unknown>>) {
	const { prompt, duration } = input;
	return (
		typeof prompt === "string" &&
		prompt.length > 0 &&
		prompt.length <= 10000 &&
		prompt === prompt.trim() &&
		prompt.isWellFormed() &&
		Array.from(prompt).length <= 5000 &&
		typeof input.prompt_optimizer === "boolean" &&
		input.enable_safety_checker === false &&
		(duration === 6 || duration === 10)
	);
}

// The OpenAPI description limits 1080p to six seconds. Neither input schema
// encodes this, and a broader price table must never enable another request.
export function validHailuoText(input: Readonly<Record<string, unknown>>) {
	return (
		hasKeys(input, textFields) &&
		validOptions(input) &&
		(input.resolution === "768p" || (input.resolution === "1080p" && input.duration === 6))
	);
}

export function validHailuoStart(input: Readonly<Record<string, unknown>>) {
	const start = input.start_image_url;
	return (
		hasKeys(input, [...textFields, "start_image_url"]) &&
		validOptions(input) &&
		input.resolution === "768p" &&
		typeof start === "string" &&
		start.isWellFormed() &&
		(start === slotPlaceholder(1) || isPublicReferenceUrl(start))
	);
}
