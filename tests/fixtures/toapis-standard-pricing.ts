import { decodeToapisPricingFeed } from "../../src/lib/shared/pricing/toapis-feed";
import { toapisFeed, toapisSnapshot } from "./toapis-feed";

export const standard = "gemini-nano-banana-3";

/** Independent of which generation of the v1 rates the installation bundles. */
export function standardPricing(basis?: string) {
	const rates = Object.entries({ "1K": "0.02", "2K": "0.025", "4K": "0.04", "8K": "0.06" });
	const feed = decodeToapisPricingFeed(
		toapisFeed({
			...toapisSnapshot,
			models: {
				...toapisSnapshot.models,
				[standard]: {
					source: standard,
					unit: "request",
					cacheAgeSeconds: null,
					receiptDelaySeconds: 0,
					references: { covered: 14 },
				},
			},
			rates: [
				...toapisSnapshot.rates,
				...rates.map(([resolution, usd]) => ({
					model: standard,
					tier: { resolution, ...(basis && { basis }) },
					usd,
				})),
			],
		}),
	);
	if (!feed) throw new Error("Invalid Standard pricing fixture.");
	return feed;
}
