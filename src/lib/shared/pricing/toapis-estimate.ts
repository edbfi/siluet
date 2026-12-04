import { creditUnits, formatCredits } from "./decimal";
import type { PriceEstimate, PriceInput } from "./estimate";
import { isPricingClock, isPricingRecord, parsePricingInstant } from "./feed";
import {
	findToapisRate,
	type ToapisPricingFeed,
	toapisConversionUrl,
	toapisRateExpiryMs,
	toapisRateSource,
} from "./toapis-feed";

function standardMetadata(value: unknown): boolean {
	if (!isPricingRecord(value)) return false;
	return Object.entries(value).every(([key, setting]) => {
		switch (key) {
			case "background":
				return setting === "auto" || setting === "transparent";
			case "output_format":
				return setting === "png";
			case "watermark":
			case "layer_decomposition":
				return setting === false;
			default:
				return false;
		}
	});
}

function standardImageOptions(options: Record<string, unknown>): boolean {
	return Object.entries(options).every(([key, value]) => {
		switch (key) {
			case "size":
				return true;
			case "disable_nsfw":
				// Studio sends a boolean preference. The advertised rate covers the standard route.
				return typeof value === "boolean";
			case "n":
				return value === 1;
			case "metadata":
				return standardMetadata(value);
			default:
				return false;
		}
	});
}

function standardVideoOptions(options: Record<string, unknown>, operation: string): boolean {
	return Object.entries(options).every(([key, setting]) => {
		if (key === "return_last_frame") return setting === false;
		if (key === "video_operation") return setting === operation;
		// Media lives outside the option object and is classified separately.
		return [
			"disable_nsfw",
			"aspect_ratio",
			"duration",
			"resolution",
			"generate_audio",
			"output_format",
		].includes(key);
	});
}

function seedanceVideoInput(input: PriceInput): boolean | undefined {
	const { sourceCount, sourceKinds, operation } = input;
	const sources = sourceKinds ?? [];
	if (sources.length !== sourceCount) return;
	const videos = sources.filter((kind) => kind === "video").length;
	const images = sources.filter((kind) => kind === "image").length;
	const audio = sources.filter((kind) => kind === "audio").length;
	if (videos > 10 || images > 30 || audio > 10) return;
	switch (operation) {
		case "animate":
			return images === 1 && sourceCount === 1 ? false : undefined;
		case "interpolate":
			return images === 2 && sourceCount === 2 ? false : undefined;
		case "edit":
			return videos > 0 ? true : undefined;
		case "generate":
			if (videos > 0) return true;
			return sources.includes("unknown") ? undefined : false;
	}
}

export function estimateToapis(
	feed: ToapisPricingFeed | undefined,
	input: PriceInput,
	nowMs: number,
	maxAttempts: number,
): PriceEstimate {
	const unknown = (
		reason: Extract<PriceEstimate, { status: "unknown" }>["reason"],
	): PriceEstimate => ({
		status: "unknown",
		reason,
		maxAttempts,
	});
	const { model, sourceCount, options, operation, count } = input;
	const isImage = model === "doubao-seedream-5-5";
	if (!isImage && model !== "seedance-2-5") return unknown("unsupported-model");
	if (!isPricingRecord(options)) return unknown("unsupported-input");
	const wireOperation =
		operation === "animate" || operation === "interpolate" ? "generate" : operation;
	const videoInput = isImage ? undefined : seedanceVideoInput(input);
	if (isImage) {
		const validSources =
			operation === "generate"
				? sourceCount === 0
				: operation === "edit" &&
					Number.isSafeInteger(sourceCount) &&
					sourceCount >= 1 &&
					sourceCount <= 10 &&
					(!input.sourceKinds || input.sourceKinds.every((kind) => kind === "image"));
		if (
			!validSources ||
			!standardImageOptions(options) ||
			!["1K", "1.5K", "2K"].some((size) => size === options.size)
		)
			return unknown("unsupported-input");
	} else if (videoInput === undefined || !standardVideoOptions(options, wireOperation)) {
		return unknown("unsupported-input");
	}
	if (!isPricingClock(nowMs)) return unknown("invalid-clock");
	if (!feed) return unknown("missing-feed");
	const sourceDate = feed.observedAt;
	if (nowMs < parsePricingInstant(sourceDate)) return unknown("invalid-clock");
	// Seedream's size names its billed resolution. Seedance is billed by video input and resolution,
	// and a resolution without its own rate stays unknown.
	const tier: Record<string, string> = isImage
		? { resolution: String(options.size) }
		: { has_video_input: String(videoInput), resolution: String(options.resolution) };
	const rate = findToapisRate(feed, model, tier);
	// References beyond those the base rate covers are each charged on top of it.
	const covered = feed.models[model]?.references?.covered ?? 0;
	const usdEach = feed.models[model]?.references?.usdEach;
	const references = isImage ? Math.max(0, sourceCount - covered) : 0;
	if (!rate || (references && !usdEach)) return unknown("rate-unavailable");
	const expiry = toapisRateExpiryMs(feed, model);
	if (nowMs >= expiry) return unknown("expired-feed");
	const extra = BigInt(references);
	const each = usdEach && references ? creditUnits(usdEach) : 0n;
	const usd = creditUnits(rate.usd) + extra * each;
	const credits = usd * BigInt(feed.creditsPerUsd);
	const provenance = {
		sourceDate,
		source: toapisRateSource(feed, model),
		creditsPerUsd: feed.creditsPerUsd,
		conversionSourceUrl: toapisConversionUrl,
		conversionCacheAgeSeconds: feed.conversion.cacheAgeSeconds,
		expiresAt: new Date(expiry).toISOString(),
	};
	if (!isImage) {
		return {
			status: "unknown",
			reason: "token-usage-unknown",
			maxAttempts,
			advertisedUnitRate: {
				unit: "million-total-tokens",
				usd: formatCredits(usd),
				approximateCredits: formatCredits(credits),
				...provenance,
			},
		};
	}
	return {
		status: "known",
		unit: "toapis_credit",
		perRequest: formatCredits(credits),
		batch: formatCredits(credits * BigInt(count)),
		usd: { perRequest: formatCredits(usd), batch: formatCredits(usd * BigInt(count)) },
		maxAttempts,
		...(usdEach &&
			references > 0 && {
				referenceImages: {
					count: references,
					usdEach,
					approximateCreditsEach: formatCredits(each * BigInt(feed.creditsPerUsd)),
				},
			}),
		...provenance,
	};
}
