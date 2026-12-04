import { fileURLToPath } from "node:url";
import {
	type PricingPaths,
	pricingFileLocation,
	loadBundledPricing as readBundledPricing,
	loadLocalPoyoPricing as resolveLocalPoyoPricing,
	loadLocalPricing as resolveLocalPricing,
} from "../../src/lib/server/services/pricing/local-feed";
import type { PricingProvider } from "../../src/lib/shared/pricing/feeds";

export {
	type CachedPricingFeed,
	canonicalJson,
	decodePricingFile,
	type PricingPaths,
	poyoBasisPairs,
	poyoBasisPath,
	poyoFeedSha256,
	pricingCachePath,
	pricingFeedConflict,
	pricingFileByteLimit,
	readLocalPricing,
} from "../../src/lib/server/services/pricing/local-feed";

/** The checkout path of a bundled pricing file, `pricing/v1/<provider>.json`. */
export function pricingBundledPath(provider: PricingProvider): string {
	return fileURLToPath(new URL(`../../pricing/${pricingFileLocation(provider)}`, import.meta.url));
}

export function loadBundledPricing(provider: PricingProvider) {
	return readBundledPricing(provider, { bundledPath: pricingBundledPath(provider) });
}

export function loadLocalPricing(
	nowMs: number,
	{ provider = "poyo", bundledPath = pricingBundledPath(provider), ...paths }: PricingPaths = {},
) {
	return resolveLocalPricing(nowMs, { provider, bundledPath, ...paths });
}

/** The selected Poyo.ai feed and the basis it pairs with, from the checkout and the cache. */
export function loadLocalPoyoPricing(
	nowMs: number,
	{ bundledPath = pricingBundledPath("poyo"), ...paths }: Omit<PricingPaths, "provider"> = {},
) {
	return resolveLocalPoyoPricing(nowMs, { bundledPath, ...paths });
}
