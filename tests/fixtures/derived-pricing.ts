// The bundled Poyo.ai feed and price basis, reconfirmed now, as `pricing:refresh` leaves them while
// upstream stays at the bundled revision. The built app reads the real clock, so a reconfirmed
// cache keeps the bundled rates and digests in Review after the bundle's own confirmation ages.
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import bundledFeed from "../../pricing/v2/poyo.json";
import bundledBasis from "../../pricing/v2/poyo-basis.json";
import {
	canonicalJson,
	poyoBasisPath,
	pricingCachePath,
} from "../../src/lib/server/services/pricing/local-feed";

/**
 * The cached pair; `basis: false` leaves the feed without its basis, so no derived row quotes.
 * `rates` and `digests` add rates beside the bundled ones at the same revision, as a later publish
 * of that revision would (G7c's fixture).
 */
export async function writeBundledPricing(
	cacheHome: string,
	{
		basis = true,
		rates = {},
		digests = {},
	}: {
		basis?: boolean;
		rates?: Readonly<Record<string, unknown>>;
		digests?: Readonly<Record<string, string>>;
	} = {},
) {
	// A cache replaces the bundle only with a confirmation of the same revision at least as recent.
	const now = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace(".000Z", "Z");
	const confirmedAt = [now, bundledFeed.confirmedAt].sort().at(-1) ?? now;
	const feed = { ...bundledFeed, confirmedAt, rates: { ...bundledFeed.rates, ...rates } };
	const feedPath = pricingCachePath(cacheHome, "poyo-v2");
	await mkdir(dirname(feedPath), { recursive: true });
	await Bun.write(feedPath, JSON.stringify({ checkedAt: confirmedAt, feed }));
	if (!basis) return;
	const feedSha256 = new Bun.CryptoHasher("sha256").update(canonicalJson(feed)).digest("hex");
	await Bun.write(
		poyoBasisPath(feedPath),
		JSON.stringify({
			...bundledBasis,
			feedSha256,
			digests: { ...bundledBasis.digests, ...digests },
		}),
	);
}

/** A new cache home holding the reconfirmed bundled pair, for `XDG_CACHE_HOME`; the caller removes it. */
export async function bundledPricingHome() {
	const cacheHome = await mkdtemp(join(tmpdir(), "siluet-bundled-pricing-"));
	await writeBundledPricing(cacheHome);
	return cacheHome;
}
