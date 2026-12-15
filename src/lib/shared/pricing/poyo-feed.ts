import { isCreditDecimal, isCreditRate } from "./decimal";
import { hasKeys, isPricingRecord, parsePricingInstant, pricingMaxAgeMs } from "./feed";

/** Pattern of model IDs in the pinned Poyo.ai catalog. */
export const poyoRateKey = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export const poyoRequiredModels = ["z-image", "seedream-5.5"] as const;
const maxRates = 1_000;
const maxDepth = 4;
const rateKind = /^[a-z][a-z0-9-]{0,63}$/;
const wholeSecond = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export type Unavailable = Readonly<{ kind: "unavailable" }>;
/** One rate per second of the requested duration, independent of resolution. */
export type RequestedSecondRate = Readonly<{ kind: "per-second"; credits: string }>;
export type FixedRate = Readonly<{ kind: "per-request"; credits: string }>;
export type ReferenceRate = Readonly<{
	kind: "per-image-with-references";
	resolutions: Readonly<Record<"1K" | "1.5K" | "2K", string>>;
	perReference: string;
}>;

export type UnfamiliarRateValue = string | UnfamiliarRateFields;
export type UnfamiliarRateFields = { readonly [key: string]: UnfamiliarRateValue };
/** A rate kind this release cannot quote. Refresh and the cache keep it unchanged. */
export type UnfamiliarRate = Readonly<{ kind: string }> & UnfamiliarRateFields;
/** Credits per requested second at each offered resolution, e.g. `{"480p": "10"}`. */
export type PerSecondRate = Readonly<{
	kind: "per-second-by-resolution";
	resolutions: Readonly<Record<string, string>>;
}>;
/**
 * Credits per resolution tier, charged per request or, with one image per request, per image.
 * Tier keys are normalised with `poyoTierKey` and matched case-insensitively.
 */
export type TierRate = Readonly<{
	kind: "per-request-by-resolution" | "per-image-by-resolution";
	resolutions: Readonly<Record<string, string>>;
}>;
/** Credits by request option value, one level per bound field (`QueueRow.price.dims`). */
export type PriceTable = { readonly [value: string]: string | PriceTable };
/**
 * Credits per request, or per requested second, from 1 to 3 levels of option values with
 * positive leaves at one depth. Keys are matched as the estimator normalises the request.
 */
export type TableRate = Readonly<{
	kind: "per-request-table" | "per-second-table";
	table: PriceTable;
}>;
/**
 * The most a request is charged: Poyo.ai reserves the table's cell and settles at most that
 * (gpt-image-2.5/2.6 Flare and Sunburst). Older builds keep it as an unfamiliar, unquoted rate.
 */
export type MaximumTableRate = Readonly<{ kind: "per-request-maximum-table"; table: PriceTable }>;
/**
 * A table's credits per request plus `perReference` for each reference the row's binding counts.
 * Older builds keep it as an unfamiliar, unquoted rate.
 */
export type ReferenceTableRate = Readonly<{
	kind: "per-request-reference-table";
	table: PriceTable;
	perReference: string;
}>;
/** One starting image is billed once, in addition to the video duration. */
export type FrameTableRate = Readonly<{
	kind: "per-second-frame-table";
	table: Readonly<Record<"480p" | "720p" | "1080p", string>>;
	perImage: string;
}>;
/** A rate the collector emits for a derived row: a fixed charge, a requested-second rate, a resolution tier or a table. */
export type DerivedRate = FixedRate | RequestedSecondRate | TierRate | TableRate | FrameTableRate;
export type PoyoRate =
	| RequestedSecondRate
	| FixedRate
	| ReferenceRate
	| PerSecondRate
	| TierRate
	| TableRate
	| MaximumTableRate
	| ReferenceTableRate
	| FrameTableRate
	| Unavailable
	| UnfamiliarRate;

export type PoyoPricingFeed = Readonly<{
	provider: "poyo";
	revision: string;
	sourceDate: string;
	confirmedAt: string;
	rates: Readonly<Record<string, PoyoRate>>;
}>;

// A build keeps rate kinds it does not know, but only in this shape: nested records whose leaves
// are credit decimals. A later kind must keep its leaves in that form, or a build that predates it
// rejects the whole feed and keeps its bundled one.
function decodeFields(value: unknown, depth: number): UnfamiliarRateFields | undefined {
	if (depth > maxDepth || !isPricingRecord(value)) return;
	const fields: Record<string, UnfamiliarRateValue> = Object.create(null);
	for (const [key, field] of Object.entries(value)) {
		if (!poyoRateKey.test(key)) return;
		if (isCreditDecimal(field)) {
			fields[key] = field;
			continue;
		}
		const child = decodeFields(field, depth + 1);
		if (!child) return;
		fields[key] = child;
	}
	return fields;
}

/** A rate kind this build cannot quote, kept unchanged, or undefined outside the grammar. */
export function decodeUnfamiliarRate(value: Record<string, unknown>): UnfamiliarRate | undefined {
	const { kind, ...rest } = value;
	if (typeof kind !== "string" || !rateKind.test(kind)) return;
	const fields = decodeFields(rest, 1);
	if (!fields) return;
	const rate: Record<string, UnfamiliarRateValue> = Object.create(null);
	rate.kind = kind;
	return Object.assign(rate, fields) as UnfamiliarRate;
}

function isUnavailable(value: unknown): boolean {
	return hasKeys(value, ["kind"]) && value.kind === "unavailable";
}

function decodeFixedRate(value: unknown): FixedRate | Unavailable | undefined {
	if (isUnavailable(value)) return { kind: "unavailable" };
	if (!hasKeys(value, ["kind", "credits"]) || value.kind !== "per-request") return;
	if (!isCreditRate(value.credits)) return;
	return { kind: value.kind, credits: value.credits };
}

/** A future rate can share the name without sharing this exact shape. */
export function isRequestedSecondRate(
	value: Record<string, unknown>,
): value is RequestedSecondRate {
	return (
		value.kind === "per-second" &&
		hasKeys(value, ["kind", "credits"]) &&
		isCreditRate(value.credits)
	);
}

export function isFrameTableRate(value: Record<string, unknown>): value is FrameTableRate {
	return (
		value.kind === "per-second-frame-table" &&
		hasKeys(value, ["kind", "table", "perImage"]) &&
		isCreditRate(value.perImage) &&
		hasKeys(value.table, ["480p", "720p", "1080p"]) &&
		Object.values(value.table).every(isCreditRate)
	);
}

function decodeReferenceRate(value: unknown): ReferenceRate | Unavailable | undefined {
	if (isUnavailable(value)) return { kind: "unavailable" };
	if (!hasKeys(value, ["kind", "resolutions", "perReference"])) return;
	const { kind, resolutions, perReference } = value;
	if (kind !== "per-image-with-references" || !isCreditRate(perReference)) return;
	if (!hasKeys(resolutions, ["1K", "1.5K", "2K"])) return;
	const { "1K": one, "1.5K": oneAndHalf, "2K": two } = resolutions;
	if (!isCreditRate(one) || !isCreditRate(oneAndHalf) || !isCreditRate(two)) return;
	return { kind, resolutions: { "1K": one, "1.5K": oneAndHalf, "2K": two }, perReference };
}

const resolutionKey = /^[0-9]{3,4}p$/;

function decodePerSecondRate(value: Record<string, unknown>): PerSecondRate | undefined {
	if (!hasKeys(value, ["kind", "resolutions"]) || !isPricingRecord(value.resolutions)) return;
	const entries = Object.entries(value.resolutions);
	if (entries.length < 1 || entries.length > 8) return;
	const resolutions: Record<string, string> = Object.create(null);
	for (const [key, credits] of entries) {
		if (!resolutionKey.test(key) || !isCreditRate(credits)) return;
		resolutions[key] = credits;
	}
	return { kind: "per-second-by-resolution", resolutions };
}

/** A tier name as the feed keys it: Poyo.ai's `480*832` becomes `480x832`. */
export function poyoTierKey(tier: string): string {
	return tier.replaceAll("*", "x");
}

const tierKinds = ["per-request-by-resolution", "per-image-by-resolution"];

/** A tier rate in its exact shape; any other shape stays an unfamiliar, unquotable rate. */
function decodeTierRate(value: Record<string, unknown>): TierRate | undefined {
	const { kind } = value;
	if (kind !== "per-request-by-resolution" && kind !== "per-image-by-resolution") return;
	if (!hasKeys(value, ["kind", "resolutions"]) || !isPricingRecord(value.resolutions)) return;
	const entries = Object.entries(value.resolutions);
	const names = new Set(entries.map(([key]) => key.toLowerCase()));
	if (entries.length < 1 || names.size !== entries.length) return;
	const resolutions: Record<string, string> = Object.create(null);
	for (const [key, credits] of entries) {
		if (!poyoRateKey.test(key) || !isCreditRate(credits)) return;
		resolutions[key] = credits;
	}
	return { kind, resolutions };
}

// Three levels keep a table's deepest record at the fourth level, as every older reader decodes it.
const maxTableLevels = 3;

/**
 * How many levels a price table has: every level nonempty, its keys distinct after case folding,
 * and every leaf a positive credit rate at one depth. Undefined for anything else.
 */
export function priceTableLevels(value: unknown, level = 1): number | undefined {
	if (level > maxTableLevels || !isPricingRecord(value)) return;
	const entries = Object.entries(value);
	const names = new Set(entries.map(([key]) => key.toLowerCase()));
	if (entries.length < 1 || names.size !== entries.length) return;
	let levels: number | undefined;
	for (const [key, child] of entries) {
		if (!poyoRateKey.test(key)) return;
		const own = isCreditRate(child) ? level : priceTableLevels(child, level + 1);
		if (own === undefined || (levels !== undefined && own !== levels)) return;
		levels = own;
	}
	return levels;
}

/** A table rate in its exact shape; any other shape stays an unfamiliar, unquotable rate. */
export function isPriceTableRate(
	value: Record<string, unknown>,
): value is TableRate | MaximumTableRate | ReferenceTableRate {
	const { kind } = value;
	const chargesReferences = kind === "per-request-reference-table";
	if (
		!chargesReferences &&
		kind !== "per-request-table" &&
		kind !== "per-second-table" &&
		kind !== "per-request-maximum-table"
	)
		return false;
	const keys = chargesReferences ? ["kind", "table", "perReference"] : ["kind", "table"];
	return (
		hasKeys(value, keys) &&
		priceTableLevels(value.table) !== undefined &&
		(!chargesReferences || isCreditRate(value.perReference))
	);
}

function decodeTableRate(
	value: Record<string, unknown>,
): TableRate | MaximumTableRate | ReferenceTableRate | undefined {
	if (!isPriceTableRate(value)) return;
	const table = decodeFields(value.table, 2);
	if (!table) return;
	const { kind } = value;
	return kind === "per-request-reference-table"
		? { kind, table, perReference: value.perReference }
		: { kind, table };
}

export function decodePoyoRate(value: unknown): PoyoRate | undefined {
	if (!isPricingRecord(value)) return;
	switch (value.kind) {
		case "unavailable":
			return isUnavailable(value) ? { kind: "unavailable" } : undefined;
		case "per-second-frame-table":
			return isFrameTableRate(value)
				? { kind: value.kind, table: { ...value.table }, perImage: value.perImage }
				: decodeUnfamiliarRate(value);
		case "per-second":
			return isRequestedSecondRate(value)
				? { kind: value.kind, credits: value.credits }
				: decodeUnfamiliarRate(value);
		case "per-request":
			return decodeFixedRate(value);
		case "per-image-with-references":
			return decodeReferenceRate(value);
		case "per-second-by-resolution":
			return decodePerSecondRate(value);
		case "per-request-by-resolution":
		case "per-image-by-resolution":
			return decodeTierRate(value) ?? decodeUnfamiliarRate(value);
		case "per-request-table":
		case "per-second-table":
		case "per-request-maximum-table":
		case "per-request-reference-table":
			return decodeTableRate(value) ?? decodeUnfamiliarRate(value);
		default:
			return decodeUnfamiliarRate(value);
	}
}

export function isFixedRate(rate: PoyoRate): rate is FixedRate {
	return rate.kind === "per-request";
}

export function isReferenceRate(rate: PoyoRate): rate is ReferenceRate {
	return rate.kind === "per-image-with-references";
}

export function isPerSecondRate(rate: PoyoRate): rate is PerSecondRate {
	return rate.kind === "per-second-by-resolution";
}

/** A tier rate in its exact shape. An unfamiliar rate that reuses a tier kind is not one. */
export function isTierRate(rate: PoyoRate): rate is TierRate {
	return tierKinds.includes(rate.kind) && decodeTierRate(rate) !== undefined;
}

function decodeRates(value: unknown): Record<string, PoyoRate> | undefined {
	if (!isPricingRecord(value)) return;
	const entries = Object.entries(value);
	if (entries.length > maxRates) return;
	if (!poyoRequiredModels.every((model) => Object.hasOwn(value, model))) return;
	const rates: Record<string, PoyoRate> = Object.create(null);
	for (const [key, entry] of entries) {
		if (!poyoRateKey.test(key)) return;
		const rate = decodePoyoRate(entry);
		if (!rate) return;
		rates[key] = rate;
	}
	return rates;
}

export function decodePoyoPricingFeed(value: unknown): PoyoPricingFeed | undefined {
	const keys = ["provider", "revision", "sourceDate", "confirmedAt", "rates"];
	if (!hasKeys(value, keys)) return;
	const { provider, revision, sourceDate, confirmedAt } = value;
	if (provider !== "poyo") return;
	if (typeof revision !== "string" || !/^[a-f\d]{40}$/i.test(revision)) return;
	const sourceTime = parsePricingInstant(sourceDate);
	if (typeof sourceDate !== "string" || !Number.isFinite(sourceTime)) return;
	if (typeof confirmedAt !== "string" || !wholeSecond.test(confirmedAt)) return;
	const confirmedTime = parsePricingInstant(confirmedAt);
	if (!Number.isFinite(confirmedTime) || confirmedTime < sourceTime) return;
	const rates = decodeRates(value.rates);
	if (!rates) return;
	return { provider, revision: revision.toLowerCase(), sourceDate, confirmedAt, rates };
}

/** The latest evidence that the pinned revision is current: the feed's confirmation. */
export function poyoConfirmationMs(feed: PoyoPricingFeed): number {
	return parsePricingInstant(feed.confirmedAt);
}

/**
 * Rates expire 30 days after their confirmation. A confirmation later than `nowMs` (a clock
 * behind the publisher, or a forged date) is ignored in favour of the source date, so the
 * expiry stays fixed for a given feed and cannot be extended past real time.
 */
export function poyoFeedExpiryMs(feed: PoyoPricingFeed, nowMs = Number.POSITIVE_INFINITY): number {
	const confirmed = poyoConfirmationMs(feed);
	const evidence = confirmed <= nowMs ? confirmed : parsePricingInstant(feed.sourceDate);
	return evidence + pricingMaxAgeMs;
}
