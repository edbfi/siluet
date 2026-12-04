import { randomUUID } from "node:crypto";
import { mkdir, open, realpath, rename, rm, rmdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isPricingClock, parsePricingInstant } from "../../src/lib/shared/pricing/feed";
import {
	isPricingProvider,
	type PricingProvider,
	type ProviderPricingFeed,
	pricingSourceDate,
} from "../../src/lib/shared/pricing/feeds";
import {
	decodePoyoBasis,
	type PoyoPriceBasis,
	poyoBasisByteLimit,
} from "../../src/lib/shared/pricing/poyo-basis";
import { poyoConfirmationMs, poyoFeedExpiryMs } from "../../src/lib/shared/pricing/poyo-feed";
import { toapisFeedExpiryMs } from "../../src/lib/shared/pricing/toapis-feed";
import {
	type CachedPricingFeed,
	canonicalJson,
	decodePricingFile,
	type PricingPaths,
	poyoBasisPairs,
	poyoBasisPath,
	pricingBundledPath,
	pricingCachePath,
	pricingFeedConflict,
	pricingFileByteLimit,
	readLocalPricing,
} from "./local-feed";

const dataUrl = "https://raw.githubusercontent.com/edbfi/siluet";
export const poyoPricingFeedUrl = `${dataUrl}/pricing-data/pricing/v1/poyo.json`;
/** The price basis published beside the Poyo.ai feed. */
export const poyoBasisPricingUrl = `${dataUrl}/pricing-data/pricing/v1/poyo-basis.json`;
export const toapisPricingFeedUrl = `${dataUrl}/pricing-data-toapis/pricing/v1/toapis.json`;
const refreshTimeoutMs = 5_000;

/** Each published feed's URL and blob limit, trailing LF included, as publish.sh limits it. */
const refreshFiles = {
	poyo: { url: poyoPricingFeedUrl, wireLimit: 64 * 1024 },
	toapis: { url: toapisPricingFeedUrl, wireLimit: 16 * 1024 },
} as const satisfies Record<PricingProvider, unknown>;

/** A published feed that is absent or that this build cannot decode: the bundled rates stay. */
export class UnpublishedFeed extends Error {
	constructor(provider: PricingProvider) {
		super(
			`${provider === "poyo" ? "Poyo.ai" : "ToAPIs"} rates are not published in a format this build reads; bundled rates stay in use.`,
		);
	}
}

type RefreshOptions = PricingPaths & {
	fetchFeed?: (url: string, init: RequestInit) => Promise<Response>;
	now?: () => number;
	timeoutMs?: number;
};

type RefreshResult = CachedPricingFeed & { status: "updated" | "unchanged"; cachePath: string };

/** The parsed JSON of a successful response of at most `byteLimit` bytes. */
async function readJsonBody(
	response: Response,
	byteLimit: number,
	signal: AbortSignal,
): Promise<unknown> {
	if (response.status !== 200 || response.redirected || !response.body) {
		void response.body?.cancel().catch(() => {});
		throw new Error(`Pricing feed request failed (HTTP ${response.status}).`);
	}
	if (Number(response.headers.get("content-length")) > byteLimit) {
		void response.body.cancel().catch(() => {});
		throw new Error("Pricing feed exceeds the size limit.");
	}

	const reader = response.body.getReader();
	const cancel = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", cancel, { once: true });
	const bytes = new Uint8Array(byteLimit);
	let length = 0;
	try {
		signal.throwIfAborted();
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			if (chunk.value.length > bytes.length - length) {
				throw new Error("Pricing feed exceeds the size limit.");
			}
			bytes.set(chunk.value, length);
			length += chunk.value.length;
		}
		signal.throwIfAborted();
	} finally {
		signal.removeEventListener("abort", cancel);
		cancel();
		reader.releaseLock();
	}

	try {
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
	} catch {
		throw new Error("Pricing feed is not valid UTF-8 JSON.");
	}
}

async function readFeed(
	provider: PricingProvider,
	response: Response,
	signal: AbortSignal,
): Promise<ProviderPricingFeed> {
	if (response.status === 404) {
		void response.body?.cancel().catch(() => {});
		throw new UnpublishedFeed(provider);
	}
	const json = await readJsonBody(response, refreshFiles[provider].wireLimit, signal);
	// A feed in another format counts as absent, so the bundled or cached rates stay in use.
	const feed = decodePricingFile(provider, json);
	if (!feed) throw new UnpublishedFeed(provider);
	return feed;
}

/**
 * The price basis beside the Poyo.ai feed, read with the published basis limit and checked
 * against the feed, or `null` while none is published.
 */
async function readBasis(
	feed: ProviderPricingFeed,
	response: Response,
	signal: AbortSignal,
): Promise<PoyoPriceBasis | null> {
	if (response.status === 404) {
		void response.body?.cancel().catch(() => {});
		return null;
	}
	const basis = decodePoyoBasis(await readJsonBody(response, poyoBasisByteLimit, signal));
	if (!basis) throw new Error("Pricing basis has an invalid schema.");
	if (feed.provider !== "poyo" || !poyoBasisPairs(feed, basis))
		throw new Error("Pricing basis does not pair with the feed.");
	return basis;
}

/** Serialise a cache entry, refusing one the reader would reject for its size. */
export function encodeCacheEntry(provider: PricingProvider, entry: CachedPricingFeed): string {
	// The cache stays compact so a feed at its published limit always fits.
	const text = `${JSON.stringify(entry)}\n`;
	if (new TextEncoder().encode(text).byteLength > pricingFileByteLimit(provider)) {
		throw new Error("Pricing cache entry exceeds the size limit.");
	}
	return text;
}

/** Serialise a cached basis, refusing one the reader would reject for its size. */
export function encodeBasisCache(basis: PoyoPriceBasis): string {
	const text = `${canonicalJson(basis)}\n`;
	if (new TextEncoder().encode(text).byteLength > poyoBasisByteLimit) {
		throw new Error("Pricing basis cache entry exceeds the size limit.");
	}
	return text;
}

async function replaceCache(path: string, text: string): Promise<void> {
	const temporary = join(dirname(path), `.feed-${randomUUID()}.tmp`);
	const file = await open(temporary, "wx", 0o600);
	try {
		try {
			await file.writeFile(text);
			await file.sync();
		} finally {
			await file.close();
		}
		await rename(temporary, path);
	} finally {
		await rm(temporary, { force: true });
	}
}

function evidenceMs(feed: ProviderPricingFeed): number {
	return feed.provider === "poyo"
		? poyoConfirmationMs(feed)
		: parsePricingInstant(pricingSourceDate(feed));
}

async function saveFeed(
	file: PricingProvider,
	cachePath: string,
	bundledPath: string,
	feed: ProviderPricingFeed,
	nowMs: number,
	basis?: { path: string; basis: PoyoPriceBasis | null },
): Promise<RefreshResult> {
	const cacheDirectory = dirname(cachePath);
	await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
	if (basename(cachePath) === basename(bundledPath)) {
		const bundledDirectory = await realpath(dirname(bundledPath)).catch((error: unknown) => {
			if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
			throw error;
		});
		if (bundledDirectory === (await realpath(cacheDirectory))) {
			throw new Error("Pricing cache and bundled snapshot must use separate paths.");
		}
	}
	// Keep the rollback check and atomic replacement in the same critical section.
	const lock = `${cachePath}.lock`;
	try {
		await mkdir(lock);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST") {
			throw new Error(
				`Pricing refresh cache is locked at ${lock}. If no refresh is running, use rmdir to remove only that empty lock directory and retry.`,
			);
		}
		throw error;
	}
	try {
		const { bundled, cache } = await readLocalPricing(bundledPath, cachePath, file);
		if (!bundled && cache === null) {
			throw new Error("Pricing cache is invalid and the bundled snapshot is unavailable.");
		}
		// A confirmation is never earlier than its source, so this covers both dates.
		if (cache && evidenceMs(cache.feed) > nowMs) {
			throw new Error(
				`Pricing cache source is dated in the future at ${cachePath}. Check the device date and retry.`,
			);
		}
		for (const previous of [bundled, cache?.feed]) {
			if (!previous) continue;
			const conflict = pricingFeedConflict(feed, previous);
			if (conflict) throw new Error(`Pricing feed rejected due to ${conflict}.`);
		}
		const previous = cache?.feed ?? bundled;
		const status = canonicalJson(feed) === canonicalJson(previous) ? "unchanged" : "updated";
		const checkedAt = new Date(nowMs).toISOString();
		// Encode both before either lands, so a size refusal replaces neither file.
		const feedText = encodeCacheEntry(file, { checkedAt, feed });
		const basisText = basis?.basis && encodeBasisCache(basis.basis);
		await replaceCache(cachePath, feedText);
		// The feed lands first. A stop before the basis lands leaves an unpaired basis, which the
		// reader ignores, so derived rates stay unknown until the next refresh.
		if (basis && basisText) await replaceCache(basis.path, basisText);
		else if (basis) await rm(basis.path, { force: true });
		return { status, checkedAt, feed, cachePath };
	} finally {
		await rmdir(lock);
	}
}

function requestFeed(
	url: string,
	fetchFeed: NonNullable<RefreshOptions["fetchFeed"]>,
	signal: AbortSignal,
) {
	return fetchFeed(url, { method: "GET", redirect: "error", credentials: "omit", signal });
}

export async function refreshPricingFeed({
	provider = "poyo",
	bundledPath = pricingBundledPath(provider),
	cachePath = pricingCachePath(undefined, provider),
	basisCachePath = poyoBasisPath(cachePath),
	fetchFeed = fetch,
	now = Date.now,
	timeoutMs = refreshTimeoutMs,
}: RefreshOptions = {}): Promise<RefreshResult> {
	if (resolve(cachePath) === resolve(bundledPath)) {
		throw new Error("Pricing cache and bundled snapshot must use separate paths.");
	}
	const signal = AbortSignal.timeout(timeoutMs);
	const response = await requestFeed(refreshFiles[provider].url, fetchFeed, signal);
	const feed = await readFeed(provider, response, signal);
	// Both Poyo.ai files are fetched and paired before either cached file is replaced.
	const basis =
		provider === "poyo"
			? await readBasis(feed, await requestFeed(poyoBasisPricingUrl, fetchFeed, signal), signal)
			: undefined;
	const nowMs = now();
	if (!isPricingClock(nowMs)) throw new Error("Local pricing clock is invalid.");
	if (evidenceMs(feed) > nowMs) throw new Error("Pricing feed is dated in the future.");
	const expiresAt = feed.provider === "poyo" ? poyoFeedExpiryMs(feed) : toapisFeedExpiryMs(feed);
	if (nowMs >= expiresAt) throw new Error("Pricing feed has expired.");
	return saveFeed(
		provider,
		cachePath,
		bundledPath,
		feed,
		nowMs,
		basis === undefined ? undefined : { path: basisCachePath, basis },
	);
}

/** Describe a refresh with the dates Review uses. */
export function describeRefresh({ status, checkedAt, feed }: RefreshResult): string {
	const checked = `Pricing ${status} at ${checkedAt}.`;
	if (feed.provider === "toapis") return `${checked} Public rates observed ${feed.observedAt}.`;
	const source = `Source ${feed.sourceDate} (${feed.revision}).`;
	const confirmed = ` Confirmed ${feed.confirmedAt}.`;
	const expires = new Date(poyoFeedExpiryMs(feed, Date.parse(checkedAt))).toISOString();
	return `${checked} ${source}${confirmed} Rates expire ${expires}.`;
}

if (import.meta.main) {
	try {
		const { values } = parseArgs({
			args: Bun.argv.slice(2),
			options: { provider: { type: "string", default: "poyo" } },
			strict: true,
		});
		if (!isPricingProvider(values.provider)) throw new Error("Choose --provider poyo or toapis.");
		const result = await refreshPricingFeed({ provider: values.provider });
		console.log(describeRefresh(result));
		console.log(result.cachePath);
	} catch (error) {
		console.error(error instanceof Error ? error.message : "Pricing refresh failed.");
		process.exitCode = 1;
	}
}
