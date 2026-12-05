import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { isPricingClock, isPricingRecord, parsePricingInstant } from "../../../shared/pricing/feed";
import {
	type PricingProvider,
	type ProviderPricingFeed,
	pricingSourceDate,
} from "../../../shared/pricing/feeds";
import {
	decodePoyoBasis,
	type PoyoPriceBasis,
	poyoBasisByteLimit,
} from "../../../shared/pricing/poyo-basis";
import {
	decodePoyoPricingFeed,
	type PoyoPricingFeed,
	poyoConfirmationMs,
} from "../../../shared/pricing/poyo-feed";
import {
	decodeToapisPricingFeed,
	toapisEffectiveObservations,
} from "../../../shared/pricing/toapis-feed";

/** Feeds already in memory, such as those embedded in the Studio build, and the Poyo.ai basis. */
export type BundledPricingFeeds = Readonly<
	Partial<Record<PricingProvider, ProviderPricingFeed | undefined>> & {
		"poyo-basis"?: PoyoPriceBasis | undefined;
	}
>;
export type PricingPaths = {
	provider?: PricingProvider;
	/** Read bundled files from these paths, else use `bundledFeeds`. */
	bundledFeeds?: BundledPricingFeeds;
	bundledPath?: string;
	cachePath?: string;
	/** Poyo.ai only: the price basis beside each feed, by default `poyo-basis.json` there. */
	basisBundledPath?: string;
	basisCachePath?: string;
};
export type CachedPricingFeed = { checkedAt: string; feed: ProviderPricingFeed };
/** Bundled and cached files: the Poyo.ai file leaves room for the cache wrapper around a 64 KiB feed. */
const pricingFiles = {
	poyo: { name: "poyo.json", byteLimit: 256 * 1024 },
	toapis: { name: "toapis.json", byteLimit: 32 * 1024 },
} as const satisfies Record<PricingProvider, unknown>;

export function pricingFileByteLimit(provider: PricingProvider): number {
	return pricingFiles[provider].byteLimit;
}

/** The price basis that pairs with a Poyo.ai feed: `poyo-basis.json` in the same directory. */
export function poyoBasisPath(feedPath: string): string {
	return join(dirname(feedPath), "poyo-basis.json");
}

/** Read a price basis file: `undefined` when it is absent, unreadable or invalid. */
export async function readPoyoBasis(path: string): Promise<PoyoPriceBasis | undefined> {
	return decodePoyoBasis(await readLocalJson(path, poyoBasisByteLimit));
}

/** A pricing file's path in the checkout and the cache, below `pricing/` or `siluet/pricing/`. */
export function pricingFileLocation(provider: PricingProvider): string {
	return `v1/${pricingFiles[provider].name}`;
}

export function pricingCachePath(
	cacheHome = process.env.XDG_CACHE_HOME,
	provider: PricingProvider = "poyo",
): string {
	const directory = cacheHome && isAbsolute(cacheHome) ? cacheHome : join(homedir(), ".cache");
	return join(directory, "siluet", "pricing", pricingFileLocation(provider));
}

/** A feed in the one format each provider publishes, or `undefined` for anything else. */
export function decodePricingFile(
	provider: PricingProvider,
	value: unknown,
): ProviderPricingFeed | undefined {
	return provider === "poyo" ? decodePoyoPricingFeed(value) : decodeToapisPricingFeed(value);
}

/**
 * Compact JSON with every record's keys sorted, so key order never makes two feeds differ. It
 * serialises records itself: an object would put integer-like keys such as "5" before "10" and
 * ahead of the rest, where `jq -S` and the published blob sort them as strings.
 */
export function canonicalJson(value: unknown): string {
	return serialize(value) ?? "null";
}

function serialize(value: unknown): string | undefined {
	if (Array.isArray(value)) return `[${value.map((item) => serialize(item) ?? "null").join(",")}]`;
	if (!isPricingRecord(value)) return JSON.stringify(value);
	const members = Object.keys(value)
		.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
		.flatMap((key) => {
			const field = serialize(value[key]);
			return field === undefined ? [] : [`${JSON.stringify(key)}:${field}`];
		});
	return `{${members.join(",")}}`;
}

/** The SHA-256 a price basis records for its feed: canonical JSON, with no trailing LF. */
export function poyoFeedSha256(feed: PoyoPricingFeed): string {
	return createHash("sha256").update(canonicalJson(feed)).digest("hex");
}

/** Whether a basis belongs to this feed: the same revision and the feed's canonical digest. */
export function poyoBasisPairs(feed: PoyoPricingFeed, basis: PoyoPriceBasis): boolean {
	return basis.revision === feed.revision && basis.feedSha256 === poyoFeedSha256(feed);
}

/** At one revision, keep every key and every rate that is not `unavailable`. */
function preservesPoyoRates(candidate: PoyoPricingFeed, current: PoyoPricingFeed): boolean {
	const nextRates: Readonly<Record<string, unknown>> = candidate.rates;
	return Object.entries(current.rates).every(
		([model, rate]) =>
			Object.hasOwn(nextRates, model) &&
			(rate.kind === "unavailable" || canonicalJson(rate) === canonicalJson(nextRates[model])),
	);
}

function poyoFeedConflict(
	candidate: PoyoPricingFeed,
	current: PoyoPricingFeed,
): "rollback" | "revision conflict" | undefined {
	// Source and confirmation ordering are independent. Neither may move backwards.
	if (poyoConfirmationMs(candidate) < poyoConfirmationMs(current)) return "rollback";
	const candidateTime = parsePricingInstant(candidate.sourceDate);
	const currentTime = parsePricingInstant(current.sourceDate);
	if (candidate.revision === current.revision) {
		return candidateTime !== currentTime || !preservesPoyoRates(candidate, current)
			? "revision conflict"
			: undefined;
	}
	if (candidateTime === currentTime) return "revision conflict";
	if (candidateTime < currentTime) return "rollback";
}

export function pricingFeedConflict(
	candidate: ProviderPricingFeed,
	current: ProviderPricingFeed,
): "rollback" | "revision conflict" | undefined {
	if (candidate.provider === "poyo" && current.provider === "poyo") {
		return poyoFeedConflict(candidate, current);
	}
	if (candidate.provider !== "toapis" || current.provider !== "toapis") return "revision conflict";
	const candidateTime = parsePricingInstant(candidate.observedAt);
	const currentTime = parsePricingInstant(current.observedAt);
	if (
		candidateTime === currentTime &&
		canonicalJson({ ...candidate, observedAt: current.observedAt }) !== canonicalJson(current)
	) {
		return "revision conflict";
	}
	// Observations are keyed by conversion URL or model ID. Check keys in both feeds
	// for rollback. A model missing from either feed is a gap.
	const prior = toapisEffectiveObservations(current);
	const next = toapisEffectiveObservations(candidate);
	if (
		Object.entries(prior).some(([page, time]) => Object.hasOwn(next, page) && next[page] < time)
	) {
		return "rollback";
	}
	if (candidateTime < currentTime) return "rollback";
}

async function readLocalJson(path: string, byteLimit: number): Promise<unknown> {
	try {
		const bytes = await Bun.file(path)
			.slice(0, byteLimit + 1)
			.arrayBuffer();
		if (bytes.byteLength > byteLimit) return null;
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) ?? null;
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
		return null;
	}
}

function decodeCache(file: PricingProvider, value: unknown): CachedPricingFeed | undefined {
	if (!isPricingRecord(value) || Object.keys(value).length !== 2) return;
	const { checkedAt, feed: rawFeed } = value;
	if (typeof checkedAt !== "string") return;
	const checkTime = parsePricingInstant(checkedAt);
	if (!Number.isFinite(checkTime)) return;
	const feed = decodePricingFile(file, rawFeed);
	if (!feed || parsePricingInstant(pricingSourceDate(feed)) > checkTime) return;
	if (feed.provider === "poyo" && poyoConfirmationMs(feed) > checkTime) return;
	return { checkedAt, feed };
}

/** A bundled feed as a file path, an in-memory feed, or none. */
type BundledSource = string | ProviderPricingFeed | undefined;

export async function readLocalPricing(
	bundledSource: BundledSource,
	cachePath: string,
	file: PricingProvider,
): Promise<{
	bundled: ProviderPricingFeed | undefined;
	cache: CachedPricingFeed | null | undefined;
}> {
	const [bundled, cache] = await Promise.all([
		loadBundledFile(file, bundledSource),
		readLocalJson(cachePath, pricingFiles[file].byteLimit),
	]);
	return {
		bundled,
		cache: cache === undefined ? undefined : (decodeCache(file, cache) ?? null),
	};
}

async function loadBundledFile(
	file: PricingProvider,
	source: BundledSource,
): Promise<ProviderPricingFeed | undefined> {
	return typeof source === "string"
		? decodePricingFile(file, await readLocalJson(source, pricingFiles[file].byteLimit))
		: source;
}

export async function loadBundledPricing(
	provider: PricingProvider,
	{ bundledFeeds, bundledPath }: Pick<PricingPaths, "bundledFeeds" | "bundledPath">,
): Promise<ProviderPricingFeed | undefined> {
	return loadBundledFile(provider, bundledPath ?? bundledFeeds?.[provider]);
}

/** The selected local feed and whether it came from the cache. */
async function selectLocalSource(
	provider: PricingProvider,
	bundledSource: BundledSource,
	cachePath: string,
): Promise<{ feed: ProviderPricingFeed; cached: boolean } | undefined> {
	const { bundled, cache } = await readLocalPricing(bundledSource, cachePath, provider);
	if (!cache || (bundled && pricingFeedConflict(cache.feed, bundled)))
		return bundled && { feed: bundled, cached: false };
	// Keep the newest source after a clock correction. The calculator checks source time itself.
	return { feed: cache.feed, cached: true };
}

export async function loadLocalPricing(
	nowMs: number,
	{
		provider = "poyo",
		bundledFeeds,
		bundledPath,
		cachePath = pricingCachePath(undefined, provider),
		...paths
	}: PricingPaths = {},
): Promise<ProviderPricingFeed | undefined> {
	if (!isPricingClock(nowMs)) return;
	if (provider === "toapis") {
		return (await selectLocalSource(provider, bundledPath ?? bundledFeeds?.toapis, cachePath))
			?.feed;
	}
	return (await loadLocalPoyoPricing(nowMs, { bundledFeeds, bundledPath, cachePath, ...paths }))
		.feed;
}

/**
 * The selected Poyo.ai feed and the price basis from the same source, cache or bundled, offered
 * only when it pairs with that feed. A cached feed never pairs with the bundled basis, and a
 * refresh that stopped between the two files leaves no pair.
 */
export async function loadLocalPoyoPricing(
	nowMs: number,
	{
		bundledFeeds,
		bundledPath,
		cachePath = pricingCachePath(undefined, "poyo"),
		basisBundledPath = bundledPath && poyoBasisPath(bundledPath),
		basisCachePath = poyoBasisPath(cachePath),
	}: Omit<PricingPaths, "provider"> = {},
): Promise<{ feed?: PoyoPricingFeed; basis?: PoyoPriceBasis }> {
	if (!isPricingClock(nowMs)) return {};
	const selected = await selectLocalSource("poyo", bundledPath ?? bundledFeeds?.poyo, cachePath);
	const feed = selected?.feed;
	if (feed?.provider !== "poyo") return {};
	const basis = selected?.cached
		? await readPoyoBasis(basisCachePath)
		: basisBundledPath
			? await readPoyoBasis(basisBundledPath)
			: bundledFeeds?.["poyo-basis"];
	return basis && poyoBasisPairs(feed, basis) ? { feed, basis } : { feed };
}
