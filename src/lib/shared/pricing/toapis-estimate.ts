import {
	poyoAspectRatios,
	toapisPixelLimits,
	toapisSeedreamResolutions,
} from "../image-studio/seedream-options";
import { customSizeError } from "../media-catalog/custom-size";
import { isSeedance2FrameModel, seedance2TextSize } from "../media-catalog/seedance-2-frames";
import {
	miniSeedLimits,
	miniVideoReferenceLimits,
	seedanceMediaWires,
} from "../media-catalog/toapis-mini";
import { nanoStandardModel } from "../media-catalog/toapis-nano";
import { creditUnits, formatCredits } from "./decimal";
import type { PriceEstimate, PriceInput } from "./estimate";
import { isPricingClock, isPricingRecord, parsePricingInstant } from "./feed";
import {
	findToapisRate,
	type ToapisPricingFeed,
	type ToapisRate,
	toapisConversionUrl,
	toapisRateExpiryMs,
	toapisRateSource,
} from "./toapis-feed";

// Seedream 5.5's size tiers. "`3K` is not supported in layer decomposition mode" (the `resolution`
// field, https://docs.toapis.com/docs/en/api-reference/images/seedream-5.5/generation), so layer
// decomposition, which this estimate already leaves unknown, never reaches it.
const shippedSizes = toapisSeedreamResolutions;
// The same guide assigns explicit sizes above 4,624,220 pixels to 3K. It does not
// identify the billed tier for smaller custom sizes.
const seedream3kPixels = {
	minPixels: 4_624_221,
	maxPixels: toapisPixelLimits.maxArea,
	maxAspect: toapisPixelLimits.maxRatio,
};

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
			case "optimize_prompt_options":
				return (
					isPricingRecord(value) && Object.keys(value).length === 1 && value.mode === "standard"
				);
			case "size":
				return true;
			case "resolution":
				return shippedSizes.some((tier) => tier === value);
			case "aspect_ratio":
				return poyoAspectRatios.some((ratio) => ratio === value);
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

function standardVideoOptions(
	options: Record<string, unknown>,
	operation: string,
	allowScalars: boolean,
): boolean {
	return Object.entries(options).every(([key, setting]) => {
		if (key === "return_last_frame") return setting === false;
		if (key === "video_operation") return setting === operation;
		if (key === "seed")
			return (
				allowScalars &&
				typeof setting === "number" &&
				Number.isInteger(setting) &&
				setting >= miniSeedLimits.min &&
				setting <= miniSeedLimits.max
			);
		if (key === "watermark") return allowScalars && typeof setting === "boolean";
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
			if (input.model === "seedance-2-mini") {
				if (images > seedanceMediaWires.image.documentedMax) return;
				if (audio > 0)
					return images >= 1 &&
						audio <= seedanceMediaWires.audio.documentedMax &&
						sourceCount === images + audio &&
						sources.indexOf("audio") === images
						? false
						: undefined;
				if (videos > 0)
					return videos === sourceCount && videos <= miniVideoReferenceLimits.max
						? true
						: undefined;
				return images === sourceCount ? false : undefined;
			}
			if (videos > 0) return true;
			return sources.includes("unknown") ? undefined : false;
	}
}

/** The ToAPIs image parameters that select a rate. */
export type ToapisImageRequest = Readonly<{
	model: string;
	/** The parameters the model's guide bills by, as the request sends them: `{ resolution: "2K" }`. */
	tier: Readonly<Record<string, string>>;
	/** Reference images the request sends. */
	references: number;
	/** Gemini web search grounding, billed per executed query, which no rate covers. */
	grounding?: boolean;
}>;

type Unknown = Extract<PriceEstimate, { status: "unknown" }>["reason"];

// Kling 4.0 ("The unit price depends on the account's pricing region and the `resolution` tier",
// https://docs.toapis.com/docs/en/api-reference/images/kling-image-4.0/generation) and Qwen 3.0
// ("rates vary by model ..., pricing region, and resolution tier",
// https://docs.toapis.com/docs/en/api-reference/images/qwen-image-3.0/generation).
// Nano Banana 3 Standard's Billing section lists mainland China and global rate lookups:
// https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3/generation#billing
const regionalModels = new Set([
	nanoStandardModel,
	"kling-image-4.0",
	"qwen-image-3.0",
	"qwen-image-3.0-pro",
]);

/** What Review says about where a ToAPIs rate applies. */
export function toapisPriceScope(model: string): string[] {
	const scope = ["When available, estimates use ToAPIs’ advertised global-site rate."];
	if (regionalModels.has(model))
		scope.push(
			"ToAPIs says this rate depends on your account's pricing region, so yours may differ.",
		);
	return scope;
}

/**
 * The estimate for a ToAPIs image request: the model's rate at the request's tier, plus
 * the stated charge for each reference beyond those the rate covers. A reference the guide does
 * not price, a tier it does not list, grounding and an expired page leave the total unknown.
 */
export function estimateToapisImage(
	feed: ToapisPricingFeed | undefined,
	{ model, tier, references, grounding }: ToapisImageRequest,
	nowMs: number,
	count = 1,
	maxAttempts: number = count,
): PriceEstimate {
	const unknown = (reason: Unknown): PriceEstimate => ({ status: "unknown", reason, maxAttempts });
	if (
		grounding ||
		!Number.isSafeInteger(references) ||
		references < 0 ||
		!Number.isSafeInteger(count) ||
		count < 1
	)
		return unknown("unsupported-input");
	if (!isPricingClock(nowMs)) return unknown("invalid-clock");
	if (!feed) return unknown("missing-feed");
	if (nowMs < parsePricingInstant(feed.observedAt)) return unknown("invalid-clock");
	const terms = Object.hasOwn(feed.models, model) ? feed.models[model].references : undefined;
	// Standard's v1 request container holds a unit reservation. Even a legacy
	// resolution-only tier cannot establish how many images will be billed.
	const delivered = model === nanoStandardModel;
	if (
		delivered &&
		(terms?.covered !== 14 ||
			terms.usdEach !== undefined ||
			feed.models[model].source !== model ||
			Object.keys(tier).length !== 1 ||
			!/^[124]K$/.test(tier.resolution))
	)
		return unknown("rate-unavailable");
	const rate =
		terms &&
		(findToapisRate(feed, model, tier) ??
			(delivered ? findToapisRate(feed, model, { ...tier, basis: "delivered" }) : undefined));
	// References the rate covers add nothing; any further one needs a stated charge.
	const charged = Math.max(0, references - (terms?.covered ?? 0));
	if (!terms || !rate || (charged > 0 && terms.usdEach === undefined))
		return unknown("rate-unavailable");
	const expiry = toapisRateExpiryMs(feed, model);
	if (nowMs >= expiry) return unknown("expired-feed");
	if (delivered) return advertisedRate(feed, rate, "delivered-image", expiry, maxAttempts);
	const perCredit = BigInt(feed.creditsPerUsd);
	const each = terms.usdEach && charged ? creditUnits(terms.usdEach) : 0n;
	const usd = creditUnits(rate.usd) + BigInt(charged) * each;
	return {
		status: "known",
		unit: "toapis_credit",
		perRequest: formatCredits(usd * perCredit),
		batch: formatCredits(usd * perCredit * BigInt(count)),
		usd: { perRequest: formatCredits(usd), batch: formatCredits(usd * BigInt(count)) },
		maxAttempts,
		...(terms.usdEach &&
			charged > 0 && {
				referenceImages: {
					count: charged,
					usdEach: terms.usdEach,
					approximateCreditsEach: formatCredits(each * perCredit),
				},
			}),
		...provenance(feed, model, expiry),
	};
}

function provenance(feed: ToapisPricingFeed, model: string, expiry: number) {
	return {
		sourceDate: feed.observedAt,
		source: toapisRateSource(feed, model),
		creditsPerUsd: feed.creditsPerUsd,
		conversionSourceUrl: toapisConversionUrl,
		conversionCacheAgeSeconds: feed.conversion.cacheAgeSeconds,
		expiresAt: new Date(expiry).toISOString(),
	};
}

/** Estimate the released ToAPIs image model from its billed size tier. */
export function estimateToapisSeedream(
	feed: ToapisPricingFeed | undefined,
	input: PriceInput,
	nowMs: number,
	maxAttempts: number,
): PriceEstimate {
	const unknown = (reason: Unknown): PriceEstimate => ({ status: "unknown", reason, maxAttempts });
	const { model, sourceCount, options, operation, count } = input;
	if (model !== "doubao-seedream-5-5") return unknown("unsupported-model");
	if (!isPricingRecord(options)) return unknown("unsupported-input");
	const validSources =
		operation === "generate"
			? sourceCount === 0
			: operation === "edit" &&
				Number.isSafeInteger(sourceCount) &&
				sourceCount >= 1 &&
				sourceCount <= 10 &&
				(!input.sourceKinds || input.sourceKinds.every((kind) => kind === "image"));
	const preset = poyoAspectRatios.find((ratio) => ratio === options.size);
	const tier = shippedSizes.find((value) => value === options.size);
	const resolution = shippedSizes.find((value) => value === options.resolution);
	const pixelTier =
		options.resolution === undefined &&
		options.aspect_ratio === undefined &&
		customSizeError(seedream3kPixels, options.size) === null
			? "3K"
			: undefined;
	if (
		(options.size !== undefined && !preset && !tier && !pixelTier) ||
		(tier && resolution && tier !== resolution) ||
		(preset && options.aspect_ratio !== undefined && preset !== options.aspect_ratio)
	)
		return unknown("unsupported-input");
	const size = resolution ?? tier ?? pixelTier ?? (preset ? "2K" : undefined);
	if (!validSources || !standardImageOptions(options) || !size) return unknown("unsupported-input");

	// Seedream's size names its billed resolution.
	return estimateToapisImage(
		feed,
		{ model, tier: { resolution: size }, references: sourceCount },
		nowMs,
		count,
		maxAttempts,
	);
}

/** Seedream uses its size tier. Seedance uses its own advertised token rate. */
export function estimateToapis(
	feed: ToapisPricingFeed | undefined,
	input: PriceInput,
	nowMs: number,
	maxAttempts: number,
): PriceEstimate {
	const { model, sourceCount, options, operation } = input;
	if (model === "doubao-seedream-5-5")
		return estimateToapisSeedream(feed, input, nowMs, maxAttempts);
	const unknown = (reason: Unknown): PriceEstimate => ({ status: "unknown", reason, maxAttempts });
	const isMini = model === "seedance-2-mini";
	const frame = operation === "animate" || operation === "interpolate";
	const isFlash = model === "seedance-2-5-flash";
	const flashEdit = isFlash && operation === "edit";
	const flashFrame = isFlash && frame;
	const seedance2Text =
		operation === "generate" && sourceCount === 0 && isSeedance2FrameModel(model);
	const seedance2Frame = frame && isSeedance2FrameModel(model);
	const seedance2 = seedance2Frame || seedance2Text;
	if (model !== "seedance-2-5" && !isMini && !flashEdit && !flashFrame && !seedance2)
		return unknown("unsupported-model");
	if (!isPricingRecord(options)) return unknown("unsupported-input");
	if (
		seedance2Text &&
		(input.sourceKinds?.length !== 0 ||
			!seedance2TextSize(model, options.resolution, options.aspect_ratio) ||
			"video_operation" in options ||
			"output_format" in options)
	)
		return unknown("unsupported-input");
	const studioTier = options.resolution === "480p" || options.resolution === "720p";
	if ((isFlash || seedance2Frame) && !studioTier) return unknown("unsupported-input");
	if (
		flashEdit &&
		(sourceCount !== 1 || input.sourceKinds?.length !== 1 || input.sourceKinds[0] !== "video")
	)
		return unknown("unsupported-input");
	const wireOperation = frame ? "generate" : operation;
	if (isMini && (wireOperation !== "generate" || !studioTier)) return unknown("unsupported-input");
	const videoInput = seedanceVideoInput(input);
	const text = operation === "generate" && sourceCount === 0;
	const allowScalars =
		isMini ||
		flashFrame ||
		seedance2 ||
		(model === "seedance-2-5" && studioTier && (text || frame));
	if (videoInput === undefined || !standardVideoOptions(options, wireOperation, allowScalars))
		return unknown("unsupported-input");
	if (!isPricingClock(nowMs)) return unknown("invalid-clock");
	if (!feed) return unknown("missing-feed");
	if (nowMs < parsePricingInstant(feed.observedAt)) return unknown("invalid-clock");
	// Standard and Fast publish token quotes for five seconds only.
	if (seedance2 && options.duration !== 5) return unknown("rate-unavailable");
	const rate = findToapisRate(feed, model, {
		...(seedance2 && { duration: "5s" }),
		has_video_input: String(videoInput),
		resolution: typeof options.resolution === "string" ? options.resolution : "",
	});
	if (
		!rate ||
		feed.models[model]?.unit !== "million-total-tokens" ||
		// Even editions on one generation page publish separate pricing guides.
		((flashFrame || seedance2) && feed.models[model].source !== model)
	)
		return unknown("rate-unavailable");
	const expiry = toapisRateExpiryMs(feed, model);
	if (nowMs >= expiry) return unknown("expired-feed");
	return advertisedRate(feed, rate, "million-total-tokens", expiry, maxAttempts);
}

function advertisedRate(
	feed: ToapisPricingFeed,
	rate: ToapisRate,
	unit: "delivered-image" | "million-total-tokens",
	expiry: number,
	maxAttempts: number,
): PriceEstimate {
	return {
		status: "unknown",
		reason: unit === "delivered-image" ? "delivery-count-unknown" : "token-usage-unknown",
		maxAttempts,
		advertisedUnitRate: {
			unit,
			usd: rate.usd,
			approximateCredits: rate.approximateCredits,
			...provenance(feed, rate.model, expiry),
		},
	};
}
