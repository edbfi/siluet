// The price of a derived Poyo.ai request (catalog engine spec, Pricing). A rate applies only on an
// exact fit: the selected feed, a basis paired with it, the row's own digest in that basis, and
// a built request body whose values match a published tier or table cell.

import { setBounds } from "../gallery/image-set";
import { isKlingSet, klingSetRate } from "../gallery/kling-image-set";
import {
	layerOperation,
	poyoLayerKey,
	poyoLayerRate,
	qualifiedLayerMembers,
} from "../gallery/positioned-layers";
import { localizedInput } from "../image-studio/derived";
import { isLocalizedKey } from "../image-studio/references";
import { billedTierOf } from "../media-catalog/billed-tier";
import { isFlashFrame } from "../media-catalog/flash-frames";
import { isGeminiOmniFrame } from "../media-catalog/gemini-omni";
import { grokStartKey, grokStartRateKey } from "../media-catalog/grok-frame";
import { isH3Frame } from "../media-catalog/h3-frames";
import { isHailuoFrame } from "../media-catalog/hailuo";
import {
	isHappyHorseFrame,
	isHappyHorseGeneration,
	isHappyHorseReference,
} from "../media-catalog/happyhorse";
import { isToapisHappyWanReference } from "../media-catalog/happywan-reference";
import { type ImageCountRule, imageCountFor, imagesField } from "../media-catalog/image-counts";
import { isKlingNegativePrompt, isLegacyKlingFrame } from "../media-catalog/legacy-kling-frames";
import { isMagiKey } from "../media-catalog/magi";
import { isToapisMuseImage2, musePixelTier } from "../media-catalog/muse";
import { isPoyoHappyWan } from "../media-catalog/poyo-happywan";
import {
	type ImageQueueRow,
	type PricedKey,
	type QueuePrice,
	type QueueRow,
	sameQueueKey,
} from "../media-catalog/queue-row";
import { isSeedance2Frame } from "../media-catalog/seedance-2-frames";
import { isExtMixed, isExtModel, isExtReference } from "../media-catalog/seedance-ext";
import {
	grokReferenceLimit,
	isGrokMedia,
	isGrokReference,
} from "../media-catalog/toapis-grok-frames";
import { toapisImageLinks } from "../media-catalog/toapis-image-links";
import { isKlingOmniMedia } from "../media-catalog/toapis-kling-omni";
import { isKling4Media } from "../media-catalog/toapis-kling4";
import { miniVideoReferenceLimits, seedanceMediaWires } from "../media-catalog/toapis-mini";
import { nanoStandardModel, nanoStandardOperation } from "../media-catalog/toapis-nano";
import { isWan26Generation } from "../media-catalog/toapis-wan26";
import { isViduFrame, viduMetadataOptions } from "../media-catalog/vidu-frames";
import { hasExtFiles, validExtBody, validExtMixedBody } from "../video-studio/ext-body";
import { type FrameRole, frameUrlProblem, readFrames } from "../video-studio/keyframes";
import { hasSubjectClip } from "../video-studio/kling-subjects";
import { kling21Start, kling21StartTier, validKling21Start } from "../video-studio/kling21";
import {
	kling30Pair,
	kling30PairRate,
	kling30PairTier,
	klingO3Pair,
	klingO3PairRate,
	klingO3StartRate,
	klingO3StartTier,
	klingStandardPairTier,
	klingStandardShotBinding,
	validKlingStandardShot,
} from "../video-studio/kling30-pair";
import { isKling45, kling45Model, validKling45Mode } from "../video-studio/kling45";
import {
	isMuseVideoGeneration,
	museVideoModel,
	validMuseVideoMode,
} from "../video-studio/muse-video";
import { omniClips } from "../video-studio/omni-clips";
import { isPixverseV7, pixverseModel, validPixverseMode } from "../video-studio/pixverse";
import {
	hailuo23Model,
	hailuoPriceBinding,
	isPoyoHailuo,
	isPoyoHailuoStart,
	validHailuoStart,
	validHailuoText,
} from "../video-studio/poyo-hailuo";
import { promptEnvelope, promptProblem } from "../video-studio/prompt-limit";
import { runwayReference, runwayReferenceRate, validRunwayReference } from "../video-studio/runway";
import { seedanceReferenceProblem } from "../video-studio/seedance-references";
import { isSeedance26Text, seedance26Model } from "../video-studio/seedance26";
import { wanGuidance } from "../video-studio/wan-guidance";
import { creditUnits, formatCredits } from "./decimal";
import type { PriceEstimate, QuotedImages } from "./estimate";
import { hasKeys, isPricingClock, isPricingRecord, parsePricingInstant } from "./feed";
import type { PricingFeeds } from "./feeds";
import { grokFrameCredits } from "./grok-frame";
import {
	isFixedRate,
	isPriceTableRate,
	isTierRate,
	type PoyoPricingFeed,
	type PoyoRate,
	type PriceTable,
	poyoConfirmationMs,
	poyoFeedExpiryMs,
	poyoTierKey,
	priceTableLevels,
} from "./poyo-feed";
import { requestedSecondCredits } from "./requested-second";
import { estimateToapis, estimateToapisImage } from "./toapis-estimate";
import { type ToapisPricingFeed, toapisModelRates } from "./toapis-feed";

type Reason = Extract<PriceEstimate, { status: "unknown" }>["reason"];
/** The pricing binding, option fields and frame roles read by an estimate. */
export type PricedRow = Pick<
	QueueRow,
	"rateKey" | "basis" | "price" | "fields" | "frames" | "fixed"
> & {
	readonly key: PricedKey;
};
/** A derived row queues one request with zero retries. */
const maxAttempts = 1;
const unknown = (reason: Reason): PriceEstimate => ({ status: "unknown", reason, maxAttempts });

/**
 * A sent value as a tier or table key: strings as sent, booleans and integers as their text, then
 * the collector's normalisation (`480*832` is `480x832`) and case folding. Anything else, such as
 * an object, NaN or a fraction, has no key.
 */
function lookupKey(value: unknown) {
	const text =
		typeof value === "string"
			? value
			: typeof value === "boolean" || (typeof value === "number" && Number.isInteger(value))
				? String(value)
				: undefined;
	return text === undefined ? undefined : poyoTierKey(text).toLowerCase();
}

/** The entry of a record whose key matches a sent value case-insensitively. */
function cell<T>(record: Readonly<Record<string, T>>, value: unknown): T | undefined {
	const wanted = lookupKey(value);
	if (wanted === undefined) return;
	return Object.entries(record).find(([key]) => key.toLowerCase() === wanted)?.[1];
}

/** A table's credits at the given keys, one per level, or undefined. */
function tableCredits(table: PriceTable, keys: readonly unknown[]) {
	let node: string | PriceTable | undefined = table;
	for (const key of keys) {
		if (!isPricingRecord(node)) return;
		node = cell(node, key);
	}
	return typeof node === "string" ? node : undefined;
}

/**
 * A request's credits, whether they are a maximum, each image's credits, and the references a
 * per-reference charge counts with each one's credits.
 */
type Credits = {
	readonly credits: bigint;
	readonly maximum: boolean;
	readonly each?: bigint;
	readonly references?: { readonly count: number; readonly each: bigint };
};

/**
 * The table key each bound dimension reads: a sent value, or the tier its size field bills at.
 * A tier priced from a source Siluet cannot read quotes its cell as a maximum.
 */
function tableKeys(
	price: QueuePrice,
	row: PricedRow,
	input: Readonly<Record<string, unknown>>,
): { keys: unknown[]; maximum: boolean } | Reason {
	const keys: unknown[] = [];
	let maximum = false;
	for (const dim of price.dims) {
		if (typeof dim === "string") {
			if (!Object.hasOwn(input, dim)) return "unsupported-input";
			keys.push(input[dim]);
			continue;
		}
		const field = row.fields.find(({ wire }) => wire === dim.tier);
		if (!field?.billedTier) return "rate-unavailable";
		const billed = billedTierOf(field, input);
		if (!billed || "disputed" in billed) return "unsupported-input";
		if ("atMost" in billed) maximum = true;
		keys.push("atMost" in billed ? billed.atMost : billed.tier);
	}
	return { keys, maximum };
}

/** How many references the bound arrays hold, repeats included; a present non-array is unknown. */
function referenceCount(wires: readonly string[], input: Readonly<Record<string, unknown>>) {
	let count = 0;
	for (const wire of wires) {
		if (!Object.hasOwn(input, wire)) continue;
		const value = input[wire];
		if (!Array.isArray(value)) return;
		count += value.length;
	}
	return count;
}

/**
 * The credits one request for `count` images costs at its rate, and whether they are a maximum, or
 * why unknown. A table's cell and a per-image tier are charged per image; references once:
 * `n × cell + refs × perReference` (multi-output image sets spec, "Price and Review").
 */
function requestCredits(
	rate: PoyoRate,
	row: PricedRow,
	input: Readonly<Record<string, unknown>>,
	count: number,
): Credits | Reason {
	// A maximum table needs `maximum`, and a reference table its counted arrays.
	if (isPriceTableRate(rate)) {
		const { price } = row;
		const perSecond = rate.kind === "per-second-table";
		const reservesMaximum = rate.kind === "per-request-maximum-table";
		const chargesReferences = rate.kind === "per-request-reference-table";
		if (!price || perSecond !== (price.seconds !== undefined)) return "rate-unavailable";
		if (reservesMaximum !== (price.maximum === "reserve")) return "rate-unavailable";
		if (chargesReferences !== (price.references !== undefined)) return "rate-unavailable";
		if (priceTableLevels(rate.table) !== price.dims.length) return "rate-unavailable";
		const resolved = tableKeys(price, row, input);
		if (typeof resolved === "string") return resolved;
		const cellCredits = tableCredits(rate.table, resolved.keys);
		if (cellCredits === undefined) return "unsupported-input";
		const each = creditUnits(cellCredits);
		let credits = each * BigInt(count);
		const maximum = resolved.maximum || reservesMaximum;
		let references: Credits["references"];
		if (chargesReferences) {
			const counted = referenceCount(price.references ?? [], input);
			if (counted === undefined) return "unsupported-input";
			references = { count: counted, each: creditUnits(rate.perReference) };
			credits += BigInt(counted) * references.each;
		}
		if (!price.seconds) return { credits, maximum, each, ...(references && { references }) };
		const seconds = input[price.seconds];
		if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= 0)
			return "unsupported-input";
		return { credits: credits * BigInt(seconds), maximum, each };
	}
	// A shipped kind takes no binding, but the per-image tier's count (`flux-3-klein`,
	// `kling-4.0-image` text).
	if (row.price && !(rate.kind === "per-image-by-resolution" && countOnly(row.price)))
		return "rate-unavailable";
	if (isFixedRate(rate)) return { credits: creditUnits(rate.credits), maximum: false };
	if (isTierRate(rate)) {
		// A per-image tier charges each requested image.
		const credits = cell(rate.resolutions, input.resolution);
		if (credits === undefined) return "unsupported-input";
		const each = creditUnits(credits);
		return { credits: each * BigInt(count), maximum: false, each };
	}
	return "rate-unavailable";
}

/** A binding of the count alone: no dimension, reference, seconds or reserve. */
const countOnly = (price: QueuePrice) =>
	price.count !== undefined &&
	price.dims.length === 0 &&
	price.references === undefined &&
	price.seconds === undefined &&
	price.maximum === undefined;

/**
 * Layerize bills at most max_images including the base. Other rows ask for `n`, or 1 without one.
 * Only whole counts within the model's range (or the set limit without an Images admission) qualify.
 */
function requestedImages(
	row: PricedRow,
	input: Readonly<Record<string, unknown>>,
	admission: ImageCountRule | undefined,
) {
	if (row.key.operation === layerOperation || row.rateKey === poyoLayerRate) {
		const cap = input.max_images;
		return sameQueueKey(poyoLayerKey, row.key) &&
			row.rateKey === poyoLayerRate &&
			typeof cap === "number" &&
			Number.isInteger(cap) &&
			cap >= 2 &&
			cap <= qualifiedLayerMembers &&
			Array.isArray(input.image_urls) &&
			input.image_urls.length === 1 &&
			typeof input.image_urls[0] === "string" &&
			!Object.hasOwn(input, "n")
			? cap
			: null;
	}
	const n = Object.hasOwn(input, "n") ? input.n : 1;
	const [min, max] = [admission?.min ?? 1, admission?.max ?? setBounds.max];
	return typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

/**
 * Whether a rate reads `n`: a bound count, or the shipped per-image kind on a row without Images.
 * A row that offers Images, the Kling series included, reads `n` only through its count binding.
 */
const readsCount = (rate: PoyoRate, row: PricedRow) =>
	row.price?.count !== undefined || (rate.kind === "per-image-by-resolution" && !imagesField(row));

/** Standard includes the offered search, reasoning and reference detail at the output tier rate. */
function standardMetadataSupported(row: PricedRow, metadata: Record<string, unknown>) {
	return Object.entries(metadata).every(([name, value]) => {
		const field = row.fields.find(({ wire }) => wire === `metadata.${name}`);
		if (name === "thinkingConfig") {
			if (!hasKeys(value, ["thinkingLevel"])) return false;
			value = value.thinkingLevel;
		}
		return typeof value === "string" && field?.values?.includes(value);
	});
}

function toapisQuote(
	feed: ToapisPricingFeed | undefined,
	row: PricedRow,
	input: Readonly<Record<string, unknown>>,
	now: number,
) {
	const { model, operation } = row.key;
	const metadata = isPricingRecord(input.metadata) ? input.metadata : {};
	const references = input.image_urls;
	const referenceCount = Array.isArray(references) ? references.length : 0;
	// A generic rate cannot price a tier inferred from exact dimensions.
	if (isToapisMuseImage2(row.key) && musePixelTier(input.size)) return unknown("rate-unavailable");
	if (model === nanoStandardModel) {
		const { resolution } = metadata;
		if (
			!nanoStandardOperation(row.key) ||
			input.n !== 1 ||
			Object.hasOwn(input, "task") ||
			(references !== undefined && !Array.isArray(references)) ||
			typeof resolution !== "string" ||
			!standardMetadataSupported(row, metadata) ||
			(operation === "text-to-image" ? referenceCount !== 0 : referenceCount === 0)
		)
			return unknown("unsupported-input");
		return estimateToapisImage(
			feed,
			{ model, tier: { resolution }, references: referenceCount },
			now,
		);
	}
	if (!feed) return unknown("missing-feed");
	const rates = toapisModelRates(feed, model);
	if (!rates.length) return unknown("rate-unavailable");
	if (references !== undefined && !Array.isArray(references)) return unknown("unsupported-input");
	const matches = rates.filter(({ tier }) =>
		Object.entries(tier).every(([key, expected]) => {
			const actual = input[key] ?? metadata[key];
			return typeof actual === "string" && actual.toLowerCase() === expected.toLowerCase();
		}),
	);
	if (matches.length !== 1) return unknown("rate-unavailable");
	return estimateToapisImage(
		feed,
		{
			model,
			tier: matches[0].tier,
			references: referenceCount,
			grounding: metadata.grounding !== undefined && metadata.grounding !== "none",
		},
		now,
	);
}

const toapisFrameRoles = {
	"first-frame-to-video": ["first_frame"],
	"first-and-last-frame-to-video": ["first_frame", "last_frame"],
} as const satisfies Record<string, readonly FrameRole[]>;

// MAGI-2 sends one starting link in an array and a scalar ending link only for paired frames.
function magiSourceCount(
	operation: PricedKey["operation"],
	input: Readonly<Record<string, unknown>>,
) {
	const { video_generation_mode: mode, image_urls: links, last_frame_url: end } = input;
	if (
		["image_with_roles", "video_with_roles", "audio_with_roles", "video_urls", "audio_urls"].some(
			(wire) => wire in input,
		)
	)
		return null;
	if (operation === "text-to-video")
		return mode === "text_to_video" && !("image_urls" in input || "last_frame_url" in input)
			? 0
			: null;
	if (mode !== "first_frame_image_to_video" || !Array.isArray(links) || links.length !== 1)
		return null;
	const [start] = links;
	if (
		typeof start !== "string" ||
		start !== start.trim() ||
		frameUrlProblem("first_frame", start, "https")
	)
		return null;
	if (operation === "first-frame-to-video") return "last_frame_url" in input ? null : 1;
	if (operation !== "first-and-last-frame-to-video") return null;
	return typeof end === "string" &&
		end === end.trim() &&
		end !== start &&
		!frameUrlProblem("last_frame", end, "https")
		? 2
		: null;
}

/** The multimodal Mini request sends ordered image links followed by ordered audio links. */
function miniAudioSources(images: unknown, audio: unknown) {
	if (
		!Array.isArray(images) ||
		images.length < 1 ||
		images.length > seedanceMediaWires.image.documentedMax ||
		!Array.isArray(audio) ||
		audio.length < 1 ||
		audio.length > seedanceMediaWires.audio.documentedMax
	)
		return null;
	const slots = [...images, ...audio];
	const kinds: ("image" | "audio")[] = [];
	const imageLinks = new Set<string>();
	for (const [i, slot] of slots.entries()) {
		const medium = i < images.length ? "image" : "audio";
		if (
			!hasKeys(slot, ["url", "role"]) ||
			slot.role !== seedanceMediaWires[medium].role ||
			typeof slot.url !== "string" ||
			slot.url !== slot.url.trim() ||
			seedanceReferenceProblem("image-audio", i + 1, slot.url, slots.length, audio.length) ||
			(medium === "audio" && imageLinks.has(slot.url))
		)
			return null;
		if (medium === "image") imageLinks.add(slot.url);
		kinds.push(medium);
	}
	return kinds;
}

// A reference video changes both the rate and the number of billed seconds.
function validSeedance26Text(input: Readonly<Record<string, unknown>>) {
	return (
		hasKeys(input, ["prompt", "duration", "resolution", "aspect_ratio", "generate_audio"]) &&
		typeof input.prompt === "string" &&
		input.prompt.trim() !== "" &&
		!promptProblem(promptEnvelope, input.prompt) &&
		typeof input.generate_audio === "boolean" &&
		typeof input.aspect_ratio === "string" &&
		["auto", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"].includes(input.aspect_ratio)
	);
}

// The same model IDs can bill source video or an inherited draft duration in
// other modes. Direct generation uses only the requested seconds at these rates.
function directGenerationRates(model: string | undefined) {
	switch (model) {
		case kling45Model:
			return { "480p": "8.8", "1080p": "35.4" };
		case pixverseModel:
			return { "480p": "5.76", "720p": "11.36", "1080p": "22.72", "2k": "42.72" };
		case seedance26Model:
			return { "720p": "50.6", "1080p": "124.5", "4k": "202.2" };
		case museVideoModel:
			return { "720p": "14.4" };
	}
}

/**
 * The estimate for a derived row's built request body (`body.input`, with the row's fixed values
 * and `n: 1`), so the quote prices what is sent. The server pairs the basis with the feed's body
 * digest before it offers either; this also requires the same revision.
 */
export function estimateDerivedPrice(
	feeds: PricingFeeds,
	row: PricedRow,
	input: Readonly<Record<string, unknown>>,
	nowMs: number,
): PriceEstimate {
	// Validate the built input even when pricing runs independently of Queue.
	const rateModel = row.rateKey?.split(":", 1)[0];
	const { model: rowModel, operation: mode } = row.key;
	if (
		(isExtModel(rowModel) || isExtModel(rateModel)) &&
		(mode === "image-reference-to-video" ||
			row.rateKey?.endsWith(":image-reference-to-video") ||
			mode === "multimodal-reference-to-video" ||
			row.rateKey?.endsWith(":multimodal-reference-to-video") ||
			Object.hasOwn(input, "reference_images") ||
			hasExtFiles(input))
	) {
		const valid = isExtMixed(row.key)
			? validExtMixedBody(input)
			: isExtReference(row.key) && validExtBody(input, rowModel);
		if (row.rateKey !== `${rowModel}:${mode}` || !valid) return unknown("unsupported-input");
		return unknown(isPricingClock(nowMs) ? "unsupported-model" : "invalid-clock");
	}
	if (
		row.rateKey === runwayReferenceRate ||
		(rowModel === runwayReference.model &&
			(mode === runwayReference.operation || Object.hasOwn(input, "image_urls")))
	) {
		if (
			!sameQueueKey(runwayReference, row.key) ||
			row.rateKey !== runwayReferenceRate ||
			row.frames ||
			!hasKeys(row.price, ["dims"]) ||
			!Array.isArray(row.price.dims) ||
			row.price.dims.length !== 1 ||
			row.price.dims[0] !== "duration"
		)
			return unknown("rate-unavailable");
		if (!isPricingRecord(input) || !validRunwayReference(input))
			return unknown("unsupported-input");
	}
	if (rowModel === kling21Start.model || rateModel === kling21Start.model) {
		const { frames, price } = row;
		if (
			!kling21StartTier(row.key) ||
			row.rateKey !== `${rowModel}:${mode}` ||
			!hasKeys(price, ["dims"]) ||
			!Array.isArray(price.dims) ||
			price.dims.length !== 1 ||
			price.dims[0] !== "duration" ||
			frames?.length !== 1 ||
			frames[0]?.role !== "start" ||
			frames[0].wire !== "start_image_url" ||
			frames[0].index !== undefined
		)
			return unknown("rate-unavailable");
		if (!isPricingRecord(input) || !validKling21Start(input)) return unknown("unsupported-input");
	}
	if (
		((rowModel === kling30Pair.model || rowModel === klingO3Pair.model) &&
			(mode !== "text-to-video" || Object.hasOwn(input, "image_urls"))) ||
		(row.rateKey !== null &&
			[kling30PairRate, klingO3PairRate, klingO3StartRate].includes(row.rateKey))
	) {
		if (!klingStandardShotBinding(row)) return unknown("rate-unavailable");
		if (
			!validKlingStandardShot(
				input,
				mode === "first-frame-to-video" ? 1 : 2,
				rowModel === kling30Pair.model,
			)
		)
			return unknown("unsupported-input");
	}
	if (rowModel === hailuo23Model || rateModel === hailuo23Model) {
		if (!hailuoPriceBinding(row)) return unknown("rate-unavailable");
		const valid = isPoyoHailuoStart(row.key) ? validHailuoStart : validHailuoText;
		if (Object.keys(row.fixed ?? {}).length || !isPricingRecord(input) || !valid(input))
			return unknown("unsupported-input");
	}
	if (directGenerationRates(rowModel) || directGenerationRates(rateModel)) {
		const expected = mode === "text-to-video" ? rowModel : `${rowModel}:${mode}`;
		if (
			row.rateKey !== expected ||
			!(
				isKling45(row.key) ||
				isPixverseV7(row.key) ||
				isMuseVideoGeneration(row.key) ||
				isSeedance26Text(row.key)
			)
		)
			return unknown("rate-unavailable");
		if (!isPricingRecord(input)) return unknown("unsupported-input");
		if (rowModel === kling45Model) {
			if (!validKling45Mode(row.key, input)) return unknown("unsupported-input");
		} else if (rowModel === pixverseModel) {
			if (!validPixverseMode(row.key, input)) return unknown("unsupported-input");
		} else {
			const { duration, resolution } = input;
			const validMode =
				rowModel === seedance26Model
					? validSeedance26Text(input)
					: validMuseVideoMode(row.key, input);
			if (
				!validMode ||
				resolution !== "720p" ||
				typeof duration !== "number" ||
				!Number.isInteger(duration) ||
				duration < 4 ||
				duration > 30
			)
				return unknown("unsupported-input");
		}
	}
	if (row.key.provider !== "toapis" || row.key.route !== "POST /v1/videos/generations") {
		// A clip on Omni 1.1 has its own flat rate. Never quote the image rate, even when it is missing.
		const flat = Object.hasOwn(input, "reference_video_urls") && omniClips(row.key)?.ignores;
		const priced = flat
			? { ...row, rateKey: `${rowModel}:video-reference-to-video`, price: { dims: ["resolution"] } }
			: row;
		return catalogPrice(feeds, priced, input, nowMs, imageCountFor(row.key), videoPricing);
	}
	if (!isPricingClock(nowMs)) return unknown("invalid-clock");
	if (
		isHailuoFrame(row.key) ||
		isGeminiOmniFrame(row.key) ||
		isKling4Media(row.key) ||
		isKlingOmniMedia(row.key) ||
		isWan26Generation(row.key)
	)
		return unknown("unsupported-model");
	const { operation } = row.key;
	const {
		model,
		prompt: _prompt,
		image_with_roles,
		video_with_roles,
		audio_with_roles,
		...options
	} = input;
	let priceMode = "generate";
	let sourceKinds: Array<"image" | "video" | "audio"> = [];
	if (isHappyHorseGeneration(row.key)) {
		const { seed, metadata } = options;
		if (
			metadata !== undefined
				? seed !== undefined || !hasKeys(metadata, ["seed"]) || metadata.seed !== 0
				: seed !== undefined &&
					(typeof seed !== "number" || !Number.isInteger(seed) || seed < 1 || seed > 2_147_483_647)
		)
			return unknown("unsupported-input");
	}
	if (isGrokMedia(row.key)) {
		const refs = isGrokReference(row.key);
		const paired = operation === "first-and-last-frame-to-video";
		const { image, last_frame, duration, resolution, aspect_ratio } = input;
		const expected = [
			"model",
			"prompt",
			"video_generation_mode",
			refs ? "reference_images" : "image",
			"duration",
			"resolution",
			"aspect_ratio",
			"disable_nsfw",
		];
		if (paired) expected.push("last_frame");
		if (
			!hasKeys(input, expected) ||
			model !== row.key.model ||
			input.video_generation_mode !==
				(refs ? "reference_images_to_video" : "first_frame_image_to_video") ||
			input.disable_nsfw !== false ||
			(refs
				? !Array.isArray(input.reference_images) ||
					input.reference_images.length < 1 ||
					input.reference_images.length > grokReferenceLimit ||
					Array.from(input.reference_images).some(
						(link) =>
							typeof link !== "string" ||
							link !== link.trim() ||
							frameUrlProblem("first_frame", link),
					)
				: typeof image !== "string" ||
					image !== image.trim() ||
					frameUrlProblem("first_frame", image)) ||
			(paired &&
				(typeof last_frame !== "string" ||
					last_frame !== last_frame.trim() ||
					last_frame === image ||
					frameUrlProblem("last_frame", last_frame))) ||
			typeof duration !== "number" ||
			!Number.isInteger(duration) ||
			duration < 1 ||
			duration > 15 ||
			(resolution === "1080p" && aspect_ratio === "21:9") ||
			!["resolution", "aspect_ratio"].every((wire) =>
				row.fields.some(
					(field) =>
						field.kind === "enum" &&
						field.wire === wire &&
						field.values?.some((value) => value === input[wire]),
				),
			)
		)
			return unknown("unsupported-input");
		return unknown("unsupported-model");
	}
	const horseFrame = isHappyHorseFrame(row.key);
	if (horseFrame || isViduFrame(row.key)) {
		const urls = options.image_urls;
		const count = operation === "first-frame-to-video" ? 1 : 2;
		if (
			model !== row.key.model ||
			image_with_roles !== undefined ||
			video_with_roles !== undefined ||
			audio_with_roles !== undefined ||
			!Array.isArray(urls) ||
			urls.length !== count ||
			new Set(urls).size !== count ||
			!Array.from(urls).every(
				(url) =>
					typeof url === "string" &&
					url === url.trim() &&
					!frameUrlProblem("first_frame", url, "https"),
			) ||
			(horseFrame && options.action !== "image-to-video") ||
			Object.keys(options).some((wire) => {
				if (wire === "image_urls" || wire === "disable_nsfw" || (horseFrame && wire === "action"))
					return false;
				if (wire === "metadata")
					return !horseFrame && !viduMetadataOptions(options.metadata, options.audio);
				return wire.includes(".") || !row.fields.some((field) => field.wire === wire);
			})
		)
			return unknown("unsupported-input");
		// None of these models has a rate for frame generation. Text charges are not a quote.
		return unknown("unsupported-model");
	} else if (isMagiKey(row.key)) {
		const count = magiSourceCount(operation, input);
		if (count === null) return unknown("unsupported-input");
		priceMode = count === 0 ? "generate" : count === 1 ? "animate" : "interpolate";
		sourceKinds = Array(count).fill("image");
	} else if (isToapisHappyWanReference(row.key)) return unknown("unsupported-model");
	else if (operation === "multimodal-reference-to-video") {
		if (model !== "seedance-2-mini" || video_with_roles !== undefined)
			return unknown("unsupported-input");
		const sources = miniAudioSources(image_with_roles, audio_with_roles);
		if (!sources) return unknown("unsupported-input");
		sourceKinds = sources;
	} else if (audio_with_roles !== undefined) return unknown("unsupported-input");
	else if (operation === "first-frame-to-video" || operation === "first-and-last-frame-to-video") {
		const parsed = readFrames(toapisFrameRoles[operation], image_with_roles);
		if ("error" in parsed || video_with_roles !== undefined) return unknown("unsupported-input");
		if (isSeedance2Frame(row.key)) {
			if (parsed.frames.some(({ url }) => !/^https:/i.test(url)))
				return unknown("unsupported-input");
		} else if (isH3Frame(row.key) || isLegacyKlingFrame(row.key)) {
			const metadata = options.metadata;
			const extra =
				isPricingRecord(metadata) && Object.keys(metadata).length === 1
					? metadata.extra
					: undefined;
			const expansion =
				model === "MiniMax-H3-Max" &&
				isPricingRecord(extra) &&
				Object.keys(extra).length === 1 &&
				row.fields.some(
					(field) =>
						field.wire === "metadata.extra.prompt_expansion_mode" &&
						field.kind === "enum" &&
						field.values?.some((value) => value === extra.prompt_expansion_mode),
				);
			const klingSettings =
				isKlingNegativePrompt(row.key) &&
				isPricingRecord(metadata) &&
				Object.keys(metadata).length > 0 &&
				Object.entries(metadata).every(([name, value]) => {
					if (name === "cfg_scale")
						return (
							row.fields.some(
								(field) => field.wire === "metadata.cfg_scale" && field.kind === "number",
							) &&
							typeof value === "number" &&
							value >= 0 &&
							value <= 1
						);
					return (
						name === "negative_prompt" &&
						typeof value === "string" &&
						!!value &&
						value === value.trim() &&
						value.isWellFormed() &&
						[...value].length <= 2500 &&
						row.fields.some(
							(field) => field.wire === "metadata.negative_prompt" && field.kind === "free-text",
						)
					);
				});
			if (
				Object.keys(options).some((wire) => {
					if (wire === "metadata") return !klingSettings && !expansion;
					return (
						wire !== "disable_nsfw" &&
						!(model === "kling-v2-6" && wire === "audio" && options.audio === false) &&
						!row.fields.some(
							(field) =>
								field.wire === wire && field.kind !== "number" && !wire.startsWith("metadata."),
						)
					);
				}) ||
				parsed.frames.some(({ url }) => !/^https:/i.test(url))
			)
				return unknown("unsupported-input");
		} else if (model !== "seedance-2-mini" && !isFlashFrame(row.key))
			return unknown("unsupported-input");
		priceMode = operation === "first-frame-to-video" ? "animate" : "interpolate";
		sourceKinds = parsed.frames.map(() => "image");
	} else if (operation === "image-reference-to-video" && isHappyHorseReference(row.key)) {
		const urls = options.reference_images;
		if (
			options.action !== "reference-to-video" ||
			Object.keys(options).some(
				(wire) =>
					!["action", "disable_nsfw", "reference_images", "metadata"].includes(wire) &&
					!row.fields.some((field) => field.wire === wire),
			) ||
			image_with_roles !== undefined ||
			video_with_roles !== undefined ||
			!Array.isArray(urls) ||
			urls.length < toapisImageLinks.min ||
			urls.length > toapisImageLinks.max ||
			!Array.from(urls).every(
				(url, i) =>
					typeof url === "string" &&
					url === url.trim() &&
					!seedanceReferenceProblem("image", i + 1, url),
			)
		)
			return unknown("unsupported-input");
		sourceKinds = urls.map(() => "image");
	} else if (operation === "image-reference-to-video" || operation === "video-reference-to-video") {
		const video = operation === "video-reference-to-video";
		const slots = video ? video_with_roles : image_with_roles;
		const other = video ? image_with_roles : video_with_roles;
		const role = video ? "reference_video" : "reference_image";
		if (
			model !== "seedance-2-mini" ||
			other !== undefined ||
			!Array.isArray(slots) ||
			slots.length < 1 ||
			slots.length > (video ? miniVideoReferenceLimits.max : 9) ||
			!Array.from(slots).every(
				(slot) =>
					hasKeys(slot, ["url", "role"]) && slot.role === role && typeof slot.url === "string",
			)
		)
			return unknown("unsupported-input");
		sourceKinds = slots.map(() => (video ? "video" : "image"));
	} else if (
		operation !== "text-to-video" ||
		(row.key.model === "happyhorse-1.1" && options.reference_images !== undefined) ||
		image_with_roles !== undefined ||
		video_with_roles !== undefined
	) {
		return unknown("unsupported-input");
	}
	if (model !== row.key.model) return unknown("unsupported-input");
	return estimateToapis(
		feeds.toapis,
		{
			provider: "toapis",
			model,
			operation: priceMode,
			sourceCount: sourceKinds.length,
			sourceKinds,
			options,
			count: 1,
			retryLimit: 0,
		},
		nowMs,
		maxAttempts,
	);
}

// Video pricing runs only on the server. Keep these rules out of the offline Image estimator.
const advertisedRate = (
	feed: PoyoPricingFeed,
	expiresAt: number,
	each: bigint,
	unit?: "output-second",
): PriceEstimate => ({
	status: "unknown",
	reason: "billed-seconds-unknown",
	maxAttempts,
	advertisedSecondRate: {
		...(unit && { unit }),
		credits: formatCredits(each),
		sourceDate: feed.sourceDate,
		revision: feed.revision,
		expiresAt: new Date(expiresAt).toISOString(),
	},
});

const videoPricing = {
	credits(rate: PoyoRate, row: PricedRow, input: Readonly<Record<string, unknown>>) {
		if (sameQueueKey(runwayReference, row.key)) {
			if (
				rate.kind !== "per-request-table" ||
				!hasKeys(rate.table, ["5", "10"]) ||
				rate.table["5"] !== "75" ||
				rate.table["10"] !== "150"
			)
				return "rate-unavailable";
			return requestCredits(rate, row, input, 1);
		}
		if (kling21StartTier(row.key)) {
			if (
				rate.kind !== "per-request-table" ||
				!hasKeys(rate.table, ["5", "10"]) ||
				rate.table["5"] !== "30" ||
				rate.table["10"] !== "60"
			)
				return "rate-unavailable";
			return requestCredits(rate, row, input, 1);
		}
		if (klingStandardPairTier(row.key) || klingO3StartTier(row.key)) {
			const o3 = row.key.model === klingO3Pair.model;
			if (
				rate.kind !== "per-second-table" ||
				!hasKeys(rate.table, ["true", "false"]) ||
				rate.table.false !== (o3 ? "10" : "27") ||
				rate.table.true !== (o3 ? "13" : "39")
			)
				return "rate-unavailable";
			return requestCredits(rate, row, input, 1);
		}
		if (isPoyoHailuo(row.key)) {
			// Both forms bind the full table, including the 1080p cell held for starts.
			if (
				rate.kind !== "per-request-table" ||
				!hasKeys(rate.table, ["768p", "1080p"]) ||
				!hasKeys(rate.table["768p"], ["6", "10"]) ||
				rate.table["768p"]["6"] !== "35" ||
				rate.table["768p"]["10"] !== "70" ||
				!hasKeys(rate.table["1080p"], ["6"]) ||
				rate.table["1080p"]["6"] !== "60"
			)
				return "rate-unavailable";
			return requestCredits(rate, row, input, 1);
		}
		const expected = directGenerationRates(row.key.model);
		if (expected) {
			const { price } = row;
			if (
				!hasKeys(price, ["dims", "seconds"]) ||
				price.seconds !== "duration" ||
				!Array.isArray(price.dims) ||
				price.dims.length !== 1 ||
				price.dims[0] !== "resolution" ||
				!isPriceTableRate(rate) ||
				rate.kind !== "per-second-table" ||
				!hasKeys(rate.table, Object.keys(expected)) ||
				Object.entries(expected).some(([tier, value]) => rate.table[tier] !== value)
			)
				return "rate-unavailable";
			return requestCredits(rate, row, input, 1);
		}
		// Never fall back to a seconds-only estimate on the Grok start, even with a wrong key.
		const grok =
			row.rateKey === grokStartRateKey ||
			(row.key.model === grokStartKey.model && row.key.operation === grokStartKey.operation);
		return (grok ? grokFrameCredits : requestedSecondCredits)(rate, row, input);
	},
	outputSeconds(
		rate: PoyoRate,
		row: PricedRow,
		input: Readonly<Record<string, unknown>>,
		feed: PoyoPricingFeed,
		expiresAt: number,
	) {
		if (!isPoyoHappyWan(row.key)) return;
		const { rateKey } = row;
		// HappyWan bills measured output seconds. A paired tier rate cannot price
		// the requested duration, even if a future feed supplies a total formula.
		const expectedKey =
			row.key.operation === "text-to-video"
				? row.key.model
				: `${row.key.model}:${row.key.operation}`;
		const rateAtTier =
			rateKey === expectedKey &&
			hasKeys(row.price, ["dims"]) &&
			Array.isArray(row.price.dims) &&
			row.price.dims.length === 1 &&
			row.price.dims[0] === "resolution" &&
			isPriceTableRate(rate) &&
			rate.kind === "per-second-table" &&
			priceTableLevels(rate.table) === 1 &&
			typeof input.resolution === "string"
				? tableCredits(rate.table, [input.resolution])
				: undefined;
		if (rateAtTier === undefined) return unknown("rate-unavailable");
		return advertisedRate(feed, expiresAt, creditUnits(rateAtTier), "output-second");
	},
	// The maker's usage.duration includes the source clip, so requested output seconds alone
	// cannot establish a total or maximum for G8e. Poyo.ai does not say how it bills a subject's clip.
	sourceSeconds(
		rate: PoyoRate,
		row: PricedRow,
		input: Readonly<Record<string, unknown>>,
		feed: PoyoPricingFeed,
		expiresAt: number,
		priced: Credits,
	) {
		const guided = wanGuidance(row.key) && Object.hasOwn(input, "reference_video_urls");
		if (!guided && !(kling30PairTier(row.key) && hasSubjectClip(input))) return;
		if (rate.kind !== "per-second-table" || priced.each === undefined || priced.maximum)
			return unknown("rate-unavailable");
		return advertisedRate(feed, expiresAt, priced.each);
	},
};

/** Offline image Review shares the pricing checks without shipping video pricing rules. */
export function estimateCatalogPrice(
	feeds: PricingFeeds,
	row: ImageQueueRow,
	input: Readonly<Record<string, unknown>>,
	nowMs: number,
	admission: ImageCountRule | undefined,
): PriceEstimate {
	return catalogPrice(feeds, row, input, nowMs, admission);
}

function catalogPrice(
	{ poyo: feed, poyoBasis: basis, toapis }: PricingFeeds,
	row: PricedRow,
	input: Readonly<Record<string, unknown>>,
	nowMs: number,
	admission: ImageCountRule | undefined,
	video?: typeof videoPricing,
): PriceEstimate {
	if (!isPricingClock(nowMs)) return unknown("invalid-clock");
	const count = requestedImages(row, input, admission);
	if (count === null) return unknown("unsupported-input");
	if (row.key.provider === "toapis") {
		// G10c quotes one image per request; a count or a sequential set is not priced (spec). Where
		// the page documents settlement per delivered image, only the local estimate is missing.
		const metadata = isPricingRecord(input.metadata) ? input.metadata : {};
		if (row.key.model === "doubao-seedream-5-0" && Object.hasOwn(metadata, "tools"))
			return unknown("unsupported-input");
		if (metadata.sequential_image_generation === "auto") return unknown("count-unpriced");
		if (count > 1)
			return unknown(admission?.refund === "undelivered" ? "count-unestimated" : "count-unpriced");
		return toapisQuote(toapis, row, input, nowMs);
	}
	// A row that offers Images reads `n` only through its count binding, so without one more than
	// one image is unpriced whatever the feed holds (`readsCount`).
	if (count > 1 && imagesField(row) && !row.price?.count) return unknown("count-unpriced");
	if (!feed) return unknown("missing-feed");
	if (nowMs < parsePricingInstant(feed.sourceDate)) return unknown("invalid-clock");
	const expiresAt = poyoFeedExpiryMs(feed, nowMs);
	if (nowMs >= expiresAt)
		return unknown(nowMs < poyoConfirmationMs(feed) ? "invalid-clock" : "expired-feed");
	if (!basis || basis.revision !== feed.revision) return unknown("rate-unavailable");
	// A row quotes only its own key: the bare model for text, `<model>:<operation>` otherwise.
	const { rateKey } = row;
	if (
		rateKey === null ||
		!Object.hasOwn(basis.digests, rateKey) ||
		basis.digests[rateKey] !== row.basis ||
		!Object.hasOwn(feed.rates, rateKey)
	)
		return unknown("rate-unavailable");
	const localized = "ideogram-v4.6-edit:localized-mask-image-edit";
	if (rateKey === localized || row.key.operation === "localized-mask-image-edit") {
		if (rateKey !== localized || !isLocalizedKey(row.key)) return unknown("rate-unavailable");
		if (!localizedInput(input)) return unknown("unsupported-input");
	}
	// The same model accepts localized edits. Ordinary rates never cover those requests.
	if (
		(rateKey === "ideogram-v4.5-edit:reference-image-edit" ||
			rateKey === "ideogram-v4.6-edit:reference-image-edit") &&
		(Object.hasOwn(input, "mask_url") || input.context_window === "auto")
	)
		return unknown("unsupported-input");
	const rate = feed.rates[rateKey];
	const outputRate = video?.outputSeconds(rate, row, input, feed, expiresAt);
	if (outputRate) return outputRate;
	// The series rate is published per image at 2K without references (multi-output image sets
	// spec, "Kling series"): a reference or an element, like any other tier, has no known price.
	if (isKlingSet(row.key)) {
		if (rateKey !== klingSetRate || rate.kind !== "per-image-by-resolution")
			return unknown("rate-unavailable");
		if (
			input.enable_sequential !== true ||
			Object.hasOwn(input, "image_urls") ||
			Object.hasOwn(input, "kling_elements")
		)
			return unknown("unsupported-input");
	}
	// A count is a billed quantity: only a rate that reads `n` quotes more than one image.
	if (count > 1 && !readsCount(rate, row)) return unknown("count-unpriced");
	const priced: Credits | Reason =
		video?.credits(rate, row, input) ?? requestCredits(rate, row, input, count);
	if (typeof priced === "string") return unknown(priced);
	const sourceRate = video?.sourceSeconds(rate, row, input, feed, expiresAt, priced);
	if (sourceRate) return sourceRate;
	const perRequest = formatCredits(priced.credits);
	// Where undelivered images are refunded, N images is the most a request is charged.
	const refunded = count > 1 && row.price?.count?.refunded === true;
	return {
		status: priced.maximum || refunded ? "maximum" : "known",
		unit: "poyo_credit",
		perRequest,
		batch: perRequest,
		maxAttempts,
		sourceDate: feed.sourceDate,
		revision: feed.revision,
		expiresAt: new Date(expiresAt).toISOString(),
		...(count > 1 &&
			priced.each !== undefined && { images: quotedImages(count, priced.each, priced) }),
	};
}

/** Review's line for N images: each image's credits, and each counted reference's once. */
function quotedImages(count: number, perImage: bigint, priced: Credits): QuotedImages {
	const each = formatCredits(perImage);
	const { references } = priced;
	return references?.count
		? { count, each, references: { count: references.count, each: formatCredits(references.each) } }
		: { count, each };
}
