// A later cached Poyo.ai feed and price basis pair, as `pricing:refresh` leaves it after G7b's
// first publish: the bundled rates plus each queued derived row's rate from the 40-rate fixture,
// with each new key's digest equal to its row's own basis.
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import bundledFeed from "../../pricing/v2/poyo.json";
import bundledBasis from "../../pricing/v2/poyo-basis.json";
import { videoQueueRows } from "../../src/lib/server/providers/poyo/video-queue";
import {
	canonicalJson,
	poyoBasisPath,
	pricingCachePath,
} from "../../src/lib/server/services/pricing/local-feed";
import { queueRows } from "../../src/lib/shared/media-catalog/image-queue";
import derived from "./poyo-derived-rates.v2.json";

const fixtureRates = derived.rates as Readonly<Record<string, unknown>>;

/** The cached pair; `basis: false` leaves the feed without its basis, so no derived row quotes. */
export async function writeDerivedPricing(cacheHome: string, { basis = true } = {}) {
	const rates: Record<string, unknown> = { ...bundledFeed.rates };
	const digests: Record<string, string> = { ...bundledBasis.digests };
	let added = 0;
	for (const row of [...queueRows, ...videoQueueRows]) {
		const key = row.rateKey;
		if (!key || Object.hasOwn(rates, key) || !Object.hasOwn(fixtureRates, key)) continue;
		rates[key] = fixtureRates[key];
		digests[key] = row.basis;
		added++;
	}
	// A cache replaces the bundle with a later confirmation of the same revision.
	const confirmedAt = new Date(Math.floor(Date.now() / 1000) * 1000)
		.toISOString()
		.replace(".000Z", "Z");
	const feed = { ...bundledFeed, confirmedAt, rates };
	const feedPath = pricingCachePath(cacheHome, "poyo-v2");
	await mkdir(dirname(feedPath), { recursive: true });
	await Bun.write(feedPath, JSON.stringify({ checkedAt: confirmedAt, feed }));
	if (basis) {
		const sha256 = new Bun.CryptoHasher("sha256").update(canonicalJson(feed)).digest("hex");
		await Bun.write(
			poyoBasisPath(feedPath),
			JSON.stringify({ revision: feed.revision, feedSha256: sha256, digests }),
		);
	}
	return { added, rates: Object.keys(rates).length };
}
