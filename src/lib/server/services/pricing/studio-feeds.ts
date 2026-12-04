import poyoFeed from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import toapisFeed from "../../../../../pricing/v1/toapis.json";
import type { PricingFeeds, PricingProvider } from "../../../shared/pricing/feeds";
import { decodePoyoBasis } from "../../../shared/pricing/poyo-basis";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { decodeToapisPricingFeed } from "../../../shared/pricing/toapis-feed";
import {
	type BundledPricingFeeds,
	loadLocalPoyoPricing,
	loadLocalPricing,
	pricingCachePath,
	loadBundledPricing as selectBundledPricing,
} from "./local-feed";

/**
 * The rates embedded in the Studio build, with the price basis beside the Poyo.ai feed. The CLI
 * reads the checkout's files instead. `loadLocalPoyoPricing` offers the basis only with the
 * bundled feed it pairs with.
 */
const embeddedFeeds: BundledPricingFeeds = {
	poyo: decodePoyoPricingFeed(poyoFeed),
	"poyo-basis": decodePoyoBasis(poyoBasis),
	toapis: decodeToapisPricingFeed(toapisFeed),
};

export function loadBundledPricing(provider: PricingProvider) {
	return selectBundledPricing(provider, { bundledFeeds: embeddedFeeds });
}

/** Load the selected local snapshots for use during browser-only composition and review. */
export async function loadStudioPricingFeeds(
	nowMs: number,
	cacheHome?: string,
): Promise<PricingFeeds> {
	const [poyo, toapis] = await Promise.all([
		loadLocalPoyoPricing(nowMs, {
			bundledFeeds: embeddedFeeds,
			cachePath: pricingCachePath(cacheHome, "poyo"),
		}),
		loadLocalPricing(nowMs, {
			provider: "toapis",
			bundledFeeds: embeddedFeeds,
			cachePath: pricingCachePath(cacheHome, "toapis"),
		}),
	]);
	return {
		poyo: poyo.feed,
		...(poyo.basis && { poyoBasis: poyo.basis }),
		toapis: toapis?.provider === "toapis" ? toapis : undefined,
	};
}
