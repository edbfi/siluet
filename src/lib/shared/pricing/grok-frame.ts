import { grokStartKey, grokStartRateKey } from "../media-catalog/grok-frame";
import { sameQueueKey } from "../media-catalog/queue-row";
import { creditUnits } from "./decimal";
import type { PricedRow } from "./derived-estimate";
import { hasKeys } from "./feed";
import { isFrameTableRate, type PoyoRate } from "./poyo-feed";

/** A starting link or a staged image counts once per generation, before uploads. */
export function grokFrameCredits(
	rate: PoyoRate,
	row: PricedRow,
	input: Readonly<Record<string, unknown>>,
) {
	const { price, frames } = row;
	if (
		!sameQueueKey(grokStartKey, row.key) ||
		row.rateKey !== grokStartRateKey ||
		!isFrameTableRate(rate) ||
		!hasKeys(price, ["dims", "seconds"]) ||
		price.seconds !== "duration" ||
		!Array.isArray(price.dims) ||
		price.dims.length !== 1 ||
		price.dims[0] !== "resolution" ||
		!Array.isArray(frames) ||
		frames.length !== 1 ||
		frames[0]?.role !== "start" ||
		frames[0].wire !== "image_urls" ||
		frames[0].index !== 0
	)
		return "rate-unavailable";
	const { duration, image_urls, resolution } = input;
	if (
		typeof duration !== "number" ||
		!Number.isInteger(duration) ||
		duration < 1 ||
		duration > 15 ||
		(resolution !== "480p" && resolution !== "720p") ||
		!Array.isArray(image_urls) ||
		image_urls.length !== 1 ||
		typeof image_urls[0] !== "string" ||
		!image_urls[0].trim() ||
		Object.hasOwn(input, "reference_image_urls")
	)
		return "unsupported-input";
	return {
		credits: creditUnits(rate.table[resolution]) * BigInt(duration) + creditUnits(rate.perImage),
		maximum: false,
	};
}
