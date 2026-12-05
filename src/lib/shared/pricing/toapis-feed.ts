// The ToAPIs pricing feed: public advertised rates from the global site, one row per model and
// tier, compacted as the catalog projections are (`projection-tables.ts`): `tables.model` and
// `tables.tier` hold each distinct value once and every row names them by index.
import { creditUnits, formatCredits, isCreditRate } from "./decimal";
import { hasKeys, isPricingRecord, parsePricingInstant, pricingMaxAgeMs } from "./feed";

export const toapisConversionUrl = "https://toapis.com/pricing";
/** The shipped models. A feed without either is not decoded. */
export const toapisRequiredModels = ["doubao-seedream-5-5", "seedance-2-5"] as const;
/** Why a model is absent from a run: its page failed to load, or it changed shape. */
export const toapisGapReasons = ["unavailable", "changed"] as const;

export type ToapisUnit = "request" | "million-total-tokens";
/** The billed parameters that select a rate, as the guide's quote rows name them. */
export type ToapisTier = Readonly<Record<string, string>>;
/** References in one request: the count the base rate covers, and the charge for each further one. */
export type ToapisReferences = Readonly<{ covered: number; usdEach?: string }>;
export type ToapisModel = Readonly<{
	/** The guide slug: `https://toapis.com/model-guide/<source>`. */
	source: string;
	unit: ToapisUnit;
	/** The page's reported cache age, and whole seconds from its receipt to `observedAt`. */
	cacheAgeSeconds: number | null;
	receiptDelaySeconds: number;
	/** Per-request models only. */
	references?: ToapisReferences;
}>;
type PageAge = Readonly<{ cacheAgeSeconds: number | null; receiptDelaySeconds: number }>;
type Row = Readonly<{ model: number; tier: number; usd: string }>;

export type ToapisPricingFeed = Readonly<{
	provider: "toapis";
	observedAt: string;
	creditsPerUsd: "200";
	conversion: PageAge;
	models: Readonly<Record<string, ToapisModel>>;
	gaps: Readonly<Record<string, (typeof toapisGapReasons)[number]>>;
	tables: Readonly<{ model: readonly string[]; tier: readonly ToapisTier[] }>;
	rows: readonly Row[];
}>;

/** One rate, expanded: USD per unit and its approximate ToAPIs credits. */
export type ToapisRate = Readonly<{
	model: string;
	tier: ToapisTier;
	usd: string;
	approximateCredits: string;
}>;

const modelKey = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,63}$/;
const tierKey = /^[a-z][a-z0-9_]{0,31}$/;
const tierValue = /^[A-Za-z0-9.]{1,16}$/;
const maxModels = 64;
const maxRows = 512;
const maxCovered = 16;

function pageAge(value: unknown, observedMs: number): PageAge | undefined {
	if (!hasKeys(value, ["cacheAgeSeconds", "receiptDelaySeconds"])) return;
	const { cacheAgeSeconds, receiptDelaySeconds } = value;
	if (
		typeof receiptDelaySeconds !== "number" ||
		!Number.isSafeInteger(receiptDelaySeconds) ||
		receiptDelaySeconds < 0 ||
		(cacheAgeSeconds !== null &&
			(typeof cacheAgeSeconds !== "number" ||
				!Number.isSafeInteger(cacheAgeSeconds) ||
				cacheAgeSeconds < 0)) ||
		(receiptDelaySeconds + (cacheAgeSeconds ?? 0)) * 1000 > observedMs
	)
		return;
	return { cacheAgeSeconds, receiptDelaySeconds };
}

function decodeReferences(value: unknown): ToapisReferences | undefined {
	if (!isPricingRecord(value)) return;
	const { covered, usdEach } = value;
	const keys = usdEach === undefined ? ["covered"] : ["covered", "usdEach"];
	if (!hasKeys(value, keys)) return;
	if (typeof covered !== "number" || !Number.isSafeInteger(covered)) return;
	if (covered < 0 || covered > maxCovered) return;
	if (usdEach === undefined) return { covered };
	return isCreditRate(usdEach) ? { covered, usdEach } : undefined;
}

function decodeModel(value: unknown, observedMs: number): ToapisModel | undefined {
	if (!isPricingRecord(value)) return;
	const { source, unit, references } = value;
	const image = unit === "request";
	const keys = ["source", "unit", "cacheAgeSeconds", "receiptDelaySeconds"];
	if (!hasKeys(value, image ? [...keys, "references"] : keys)) return;
	if (typeof source !== "string" || !slug.test(source)) return;
	if (!image && unit !== "million-total-tokens") return;
	const { cacheAgeSeconds, receiptDelaySeconds } = value;
	const age = pageAge({ cacheAgeSeconds, receiptDelaySeconds }, observedMs);
	if (!age) return;
	if (!image) return { source, unit, ...age };
	const decoded = decodeReferences(references);
	return decoded && { source, unit, ...age, references: decoded };
}

function decodeTier(value: unknown): ToapisTier | undefined {
	if (!isPricingRecord(value)) return;
	const entries = Object.entries(value);
	if (entries.length > 4) return;
	const tier: Record<string, string> = {};
	for (const [key, setting] of entries) {
		if (!tierKey.test(key) || typeof setting !== "string" || !tierValue.test(setting)) return;
		tier[key] = setting;
	}
	return tier;
}

/** A tier's identity: its keys in order and its values matched case-insensitively. */
function tierName(tier: ToapisTier): string {
	return Object.keys(tier)
		.sort()
		.map((key) => `${key}=${tier[key].toLowerCase()}`)
		.join("|");
}

function approximateCredits(usd: string): string | undefined {
	const credits = formatCredits(creditUnits(usd) * 200n);
	return isCreditRate(credits) ? credits : undefined;
}

export function decodeToapisPricingFeed(value: unknown): ToapisPricingFeed | undefined {
	const keys = ["provider", "observedAt", "creditsPerUsd", "conversion", "models", "gaps"];
	if (!hasKeys(value, [...keys, "tables", "rows"])) return;
	const { provider, observedAt, creditsPerUsd } = value;
	if (provider !== "toapis" || creditsPerUsd !== "200" || typeof observedAt !== "string") return;
	const observedMs = parsePricingInstant(observedAt);
	if (
		!Number.isFinite(observedMs) ||
		observedMs < 0 ||
		`${new Date(observedMs).toISOString().slice(0, 19)}Z` !== observedAt
	)
		return;
	const conversion = pageAge(value.conversion, observedMs);
	if (!conversion || !isPricingRecord(value.models) || !isPricingRecord(value.gaps)) return;

	const models: Record<string, ToapisModel> = {};
	const modelEntries = Object.entries(value.models);
	if (modelEntries.length > maxModels) return;
	for (const [model, entry] of modelEntries) {
		const decoded = modelKey.test(model) ? decodeModel(entry, observedMs) : undefined;
		if (!decoded) return;
		models[model] = decoded;
	}
	if (!toapisRequiredModels.every((model) => Object.hasOwn(models, model))) return;
	const gaps: Record<string, (typeof toapisGapReasons)[number]> = {};
	const gapEntries = Object.entries(value.gaps);
	if (gapEntries.length > maxModels) return;
	for (const [model, reason] of gapEntries) {
		const known = toapisGapReasons.find((name) => name === reason);
		if (!modelKey.test(model) || Object.hasOwn(models, model) || !known) return;
		gaps[model] = known;
	}

	const { tables, rows } = value;
	if (!hasKeys(tables, ["model", "tier"]) || !Array.isArray(rows) || rows.length > maxRows) return;
	const modelTable: unknown = tables.model;
	const tierTable: unknown = tables.tier;
	if (!Array.isArray(modelTable) || !Array.isArray(tierTable)) return;
	// Every model has rows, and a table holds each value once.
	if (
		modelTable.length !== modelEntries.length ||
		new Set(modelTable).size !== modelTable.length ||
		!modelTable.every((model) => typeof model === "string" && Object.hasOwn(models, model))
	)
		return;
	const tiers: ToapisTier[] = [];
	for (const raw of tierTable as unknown[]) {
		const tier = decodeTier(raw);
		if (!tier) return;
		tiers.push(tier);
	}
	// Each entry once; models may write one value in different cases (`1K`, `1k`).
	if (
		new Set(tiers.map((tier) => JSON.stringify(Object.entries(tier).sort()))).size !== tiers.length
	)
		return;

	const decodedRows: Row[] = [];
	const seen = new Set<string>();
	const shapes = new Map<number, string>();
	const used = new Set<number>();
	const usedTiers = new Set<number>();
	for (const raw of rows as unknown[]) {
		if (!hasKeys(raw, ["model", "tier", "usd"])) return;
		const { model, tier, usd } = raw;
		if (
			typeof model !== "number" ||
			typeof tier !== "number" ||
			!Number.isSafeInteger(model) ||
			!Number.isSafeInteger(tier) ||
			model < 0 ||
			tier < 0 ||
			model >= modelTable.length ||
			tier >= tiers.length ||
			!isCreditRate(usd) ||
			!approximateCredits(usd)
		)
			return;
		const name = `${model}:${tierName(tiers[tier])}`;
		const shape = Object.keys(tiers[tier]).sort().join();
		// One rate per model and tier, and every tier of a model names the same parameters.
		if (seen.has(name) || (shapes.get(model) ?? shape) !== shape) return;
		seen.add(name);
		shapes.set(model, shape);
		used.add(model);
		usedTiers.add(tier);
		decodedRows.push({ model, tier, usd });
	}
	if (used.size !== modelTable.length || usedTiers.size !== tiers.length) return;
	return {
		provider,
		observedAt,
		creditsPerUsd,
		conversion,
		models,
		gaps,
		tables: { model: modelTable as string[], tier: tiers },
		rows: decodedRows,
	};
}

/** A model's rates, expanded, in feed order. */
export function toapisModelRates(feed: ToapisPricingFeed, model: string): ToapisRate[] {
	const index = feed.tables.model.indexOf(model);
	return feed.rows
		.filter((row) => row.model === index)
		.map(({ tier, usd }) => ({
			model,
			tier: feed.tables.tier[tier],
			usd,
			approximateCredits: approximateCredits(usd) ?? "",
		}));
}

/**
 * The model's rate at exactly this tier: the same parameters, each value matched without regard
 * to case (the Seedance guide writes `4k` where the request may send `4K`).
 */
export function findToapisRate(
	feed: ToapisPricingFeed,
	model: string,
	tier: ToapisTier,
): ToapisRate | undefined {
	const name = tierName(tier);
	return toapisModelRates(feed, model).find((rate) => tierName(rate.tier) === name);
}

function observationMs(observedMs: number, age: PageAge): number {
	return observedMs - (age.receiptDelaySeconds + (age.cacheAgeSeconds ?? 0)) * 1000;
}

/** When each page was observed, keyed by conversion URL or model ID. */
export function toapisEffectiveObservations(feed: ToapisPricingFeed): Record<string, number> {
	const observedMs = parsePricingInstant(feed.observedAt);
	return {
		[toapisConversionUrl]: observationMs(observedMs, feed.conversion),
		...Object.fromEntries(
			Object.entries(feed.models).map(([model, age]) => [model, observationMs(observedMs, age)]),
		),
	};
}

/** A model's rates expire 30 days after the older of its page and the conversion page. */
export function toapisRateExpiryMs(feed: ToapisPricingFeed, model: string): number {
	const observations = toapisEffectiveObservations(feed);
	return (
		Math.min(observations[toapisConversionUrl], observations[model] ?? -Infinity) + pricingMaxAgeMs
	);
}

export function toapisFeedExpiryMs(feed: ToapisPricingFeed): number {
	return Math.min(...Object.values(toapisEffectiveObservations(feed))) + pricingMaxAgeMs;
}

/** Where a quote's rate came from, as a stored estimate records it. */
export type ToapisRateSource = Readonly<{
	url: string;
	scope: "public-advertised";
	region: "global-site";
	tier: null;
	publishedAt: null;
	cacheAgeSeconds: number | null;
}>;

export function validToapisCacheAge(value: unknown, observedMs: number): value is number | null {
	return (
		value === null ||
		(typeof value === "number" &&
			Number.isSafeInteger(value) &&
			value >= 0 &&
			value * 1000 <= observedMs)
	);
}

/** A model's rate source: its guide page on the global site, with that page's reported age. */
export function toapisRateSource(feed: ToapisPricingFeed, model: string): ToapisRateSource {
	const { source, cacheAgeSeconds } = feed.models[model];
	return {
		url: `https://toapis.com/model-guide/${source}`,
		scope: "public-advertised",
		region: "global-site",
		tier: null,
		publishedAt: null,
		cacheAgeSeconds,
	};
}

/** A stored quote's rate source for the guide at `slug`, or `undefined`. */
export function decodeToapisRateSource(
	value: unknown,
	slug: string,
	observedMs: number,
): ToapisRateSource | undefined {
	if (!hasKeys(value, ["url", "scope", "region", "tier", "publishedAt", "cacheAgeSeconds"])) {
		return;
	}
	const { url, scope, region, tier, publishedAt, cacheAgeSeconds } = value;
	if (
		url !== `https://toapis.com/model-guide/${slug}` ||
		scope !== "public-advertised" ||
		region !== "global-site" ||
		tier !== null ||
		publishedAt !== null ||
		!validToapisCacheAge(cacheAgeSeconds, observedMs)
	)
		return;
	return { url, scope, region, tier, publishedAt, cacheAgeSeconds };
}
