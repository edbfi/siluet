import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import poyoBundle from "../../../../../pricing/v1/poyo.json";
import poyoBasisBundle from "../../../../../pricing/v1/poyo-basis.json";
import toapisFeed from "../../../../../pricing/v1/toapis.json";
import pinned from "../../../../../scripts/media-catalog/sources/poyo-51e1b35.json";
import { unpricedFor } from "../../../../../scripts/pricing/providers/poyo/unpriced";
import h3Fixture from "../../../../../tests/fixtures/h3-rate.json";
import pair from "../../../../../tests/fixtures/poyo-basis-pair.json";
import {
	toapisFeed as tabulateFeed,
	toapisSnapshot,
} from "../../../../../tests/fixtures/toapis-feed";
import { validateDerivedDraft } from "../../../shared/image-studio/derived";
import { slotPlaceholder } from "../../../shared/image-studio/file-edit";
import { buildPoyoDerivedTemplate } from "../../../shared/image-studio/poyo-derived";
import { queueRowFor, poyoQueueRows as queueRows } from "../../../shared/media-catalog/image-queue";
import { isPoyoHappyWan } from "../../../shared/media-catalog/poyo-happywan";
import { poyoLayerRow } from "../../../shared/media-catalog/poyo-layer";
import type { ImageQueueOperation, ImageQueueRow } from "../../../shared/media-catalog/queue-row";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import { estimatePrice } from "../../../shared/pricing/estimate";
import { decodePoyoBasis, poyoBasisByteLimit } from "../../../shared/pricing/poyo-basis";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { decodeToapisPricingFeed } from "../../../shared/pricing/toapis-feed";
import { ideogramMask } from "../../providers/poyo/ideogram-set.fixture";
import { videoQueueRows } from "../../providers/poyo/video-queue";
import {
	loadLocalPoyoPricing,
	loadLocalPricing,
	poyoBasisPairs,
	poyoBasisPath,
	poyoFeedSha256,
	pricingCachePath,
	pricingFeedConflict,
} from "./local-feed";
import { loadStudioPricingFeeds } from "./studio-feeds";

const day = 24 * 60 * 60 * 1000;
let directory: string;

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "siluet-review-prices-"));
});

afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

async function writeCache(path: string, value: unknown) {
	await mkdir(dirname(path), { recursive: true });
	await Bun.write(path, typeof value === "string" ? value : JSON.stringify(value));
}

function iso(ms: number) {
	return new Date(ms).toISOString().replace(".000Z", "Z");
}

test("Studio resolves each provider from embedded pricing and a valid newer local cache", async () => {
	// A cache replaces the bundle only when its source and confirmation are newer.
	const sourceTime = Date.parse(poyoBundle.confirmedAt);
	const now = sourceTime + 2 * day;
	const check = new Date(now).toISOString();
	const candidate = {
		...poyoBundle,
		revision: (poyoBundle.revision[0] === "a" ? "b" : "a").repeat(40),
		sourceDate: iso(sourceTime + day),
		confirmedAt: iso(sourceTime + day),
	};
	// Older than the bundled source, so the cache is rejected as a rollback.
	const rollback = {
		...candidate,
		sourceDate: iso(Date.parse(poyoBundle.sourceDate) - day),
	};
	const path = pricingCachePath(directory, "poyo");
	// The bundled feed arrives with its basis. A cached feed without its own basis carries none.
	expect<unknown>(await loadStudioPricingFeeds(now, directory)).toEqual({
		poyo: poyoBundle,
		poyoBasis: poyoBasisBundle,
		toapis: toapisFeed,
	});
	await writeCache(path, { checkedAt: check, feed: candidate });
	expect<unknown>(await loadStudioPricingFeeds(now, directory)).toEqual({
		poyo: candidate,
		toapis: toapisFeed,
	});
	for (const invalid of [{ checkedAt: check, feed: rollback }, "not json"]) {
		await writeCache(path, invalid);
		expect<unknown>(await loadStudioPricingFeeds(now, directory)).toEqual({
			poyo: poyoBundle,
			poyoBasis: poyoBasisBundle,
			toapis: toapisFeed,
		});
	}
});

describe("ToAPIs local rates", () => {
	const observed = Date.parse(toapisFeed.observedAt);
	const now = observed + 2 * day;
	const checkedAt = new Date(now).toISOString();
	const studio = async () => (await loadStudioPricingFeeds(now, directory)).toapis;
	/** The bundled feed observed later, with one model's page older than the bundle's. */
	function later(stale?: string) {
		return {
			...toapisFeed,
			observedAt: iso(observed + day),
			models: Object.fromEntries(
				Object.entries(toapisFeed.models).map(([model, entry]) => [
					model,
					model === stale ? { ...entry, cacheAgeSeconds: 2 * 86_400 } : entry,
				]),
			),
		};
	}

	test("live under pricing/v1", () => {
		expect(pricingCachePath("/custom/cache", "toapis")).toBe(
			"/custom/cache/siluet/pricing/v1/toapis.json",
		);
	});

	test("a newer cache replaces the bundle unless one model's page moved back", async () => {
		await writeCache(pricingCachePath(directory, "toapis"), { checkedAt, feed: later() });
		expect<unknown>(await studio()).toEqual(later());
		await writeCache(pricingCachePath(directory, "toapis"), {
			checkedAt,
			feed: later("kling-image-4.0"),
		});
		expect<unknown>(await studio()).toEqual(toapisFeed);
	});

	test("a model absent from the cache is a gap, not a rollback", async () => {
		const { "flux-2-pro": _, ...models } = later().models;
		const index = toapisFeed.tables.model.indexOf("flux-2-pro");
		const gap = {
			...later(),
			models,
			gaps: { "flux-2-pro": "changed" },
			tables: {
				...toapisFeed.tables,
				model: toapisFeed.tables.model.filter((model) => model !== "flux-2-pro"),
			},
			rows: toapisFeed.rows
				.filter((row) => row.model !== index)
				.map((row) => ({ ...row, model: row.model > index ? row.model - 1 : row.model })),
		};
		const tiers = new Set(gap.rows.map((row) => row.tier));
		// Keep only the tiers the remaining rows name, renumbered.
		const kept = toapisFeed.tables.tier.flatMap((tier, at) => (tiers.has(at) ? [tier] : []));
		const renumber = new Map([...tiers].sort((a, b) => a - b).map((at, to) => [at, to]));
		const compact = {
			...gap,
			tables: { ...gap.tables, tier: kept },
			rows: gap.rows.map((row) => ({ ...row, tier: renumber.get(row.tier) ?? -1 })),
		};
		await writeCache(pricingCachePath(directory, "toapis"), { checkedAt, feed: compact });
		expect<unknown>(await studio()).toEqual(compact);
	});

	test("compares each page with the same model's page, not its neighbour's", async () => {
		// In the cache Seedream takes the missing model's slot. Its page is a second older
		// than its installed page, yet as new as the missing model's installed page.
		const shift = 60;
		const missing = "missing-model";
		const retained = "doubao-seedream-5-5";
		const next = toapisSnapshot.models[retained];
		const installed = decodeToapisPricingFeed(
			tabulateFeed({
				...toapisSnapshot,
				observedAt: iso(observed),
				models: {
					[missing]: { ...next, source: missing, receiptDelaySeconds: 1 },
					...toapisSnapshot.models,
				},
				rates: [{ model: missing, tier: {}, usd: "0.01" }, ...toapisSnapshot.rates],
			}),
		);
		const cached = decodeToapisPricingFeed(
			tabulateFeed({
				...toapisSnapshot,
				observedAt: iso(observed + shift * 1000),
				models: { ...toapisSnapshot.models, [retained]: { ...next, cacheAgeSeconds: shift + 1 } },
				gaps: { [missing]: "unavailable" },
			}),
		);
		if (!installed || !cached) throw new Error("The test feeds must decode.");
		const cachePath = pricingCachePath(directory, "toapis");
		await writeCache(cachePath, { checkedAt, feed: cached });
		const options = { provider: "toapis", bundledFeeds: { toapis: installed }, cachePath } as const;
		expect<unknown>(await loadLocalPricing(now, options)).toEqual(installed);
		expect(pricingFeedConflict(cached, installed)).toBe("rollback");
	});

	test("a cached feed in the earlier format counts as absent", async () => {
		const earlier = {
			version: 2,
			provider: "toapis",
			observedAt: iso(observed + day),
			creditsPerUsd: "200",
			conversionSourceUrl: "https://toapis.com/pricing",
			conversionCacheAgeSeconds: null,
			receiptDelaySeconds: { conversion: 0, image: 0, video: 0 },
			rates: [],
			gaps: [],
		};
		await writeCache(pricingCachePath(directory, "toapis"), { checkedAt, feed: earlier });
		expect<unknown>(await studio()).toEqual(toapisFeed);
	});
});

describe("confirmed PoYo cache", () => {
	const bundled = decodePoyoPricingFeed(poyoBundle);
	if (!bundled) throw new Error("Invalid bundled feed");
	const confirmed = Date.parse(bundled.confirmedAt);
	const later = { ...bundled, confirmedAt: iso(confirmed + 3 * day) };
	const now = confirmed + 4 * day;
	const checkedAt = new Date(now).toISOString();
	const studio = () => loadStudioPricingFeeds(now, directory).then(({ poyo }) => poyo);
	const cachePath = () => pricingCachePath(directory, "poyo");

	test("lives under pricing/v1", () => {
		expect(pricingCachePath("/custom/cache", "poyo")).toBe(
			"/custom/cache/siluet/pricing/v1/poyo.json",
		);
	});

	test("selects a later confirmation of the bundled revision", async () => {
		await writeCache(cachePath(), { checkedAt, feed: later });
		expect<unknown>(await studio()).toEqual(later);
	});

	test("rejects a cache confirmed after its check", async () => {
		await writeCache(cachePath(), { checkedAt: iso(confirmed + 2 * day), feed: later });
		expect<unknown>(await studio()).toEqual(bundled);
	});

	test("rejects a cache confirmed before the bundle", async () => {
		const older = { ...bundled, confirmedAt: bundled.sourceDate };
		const newerBundle = { ...bundled, confirmedAt: iso(confirmed + day) };
		expect(pricingFeedConflict(older, newerBundle)).toBe("rollback");
		expect(
			pricingFeedConflict(
				{ ...later, revision: "c".repeat(40), sourceDate: iso(confirmed + day) },
				{ ...later, confirmedAt: iso(confirmed + 4 * day) },
			),
		).toBe("rollback");
	});

	test("rejects a removed key or a changed unfamiliar rate at the same revision", () => {
		const current = decodePoyoPricingFeed(h3Fixture);
		if (!current) throw new Error("Invalid H3 fixture");
		const { "h3-max": _, ...withoutH3 } = current.rates;
		const changed = {
			...current.rates,
			"h3-max": {
				kind: "per-second-by-resolution",
				resolutions: { "480p": "11", "768p": "16", "1080p": "32" },
			},
		};
		expect(pricingFeedConflict({ ...current, rates: withoutH3 }, current)).toBe(
			"revision conflict",
		);
		expect(pricingFeedConflict({ ...current, rates: changed }, current)).toBe("revision conflict");
		expect(
			pricingFeedConflict(
				{ ...current, rates: { ...current.rates, extra: { kind: "unavailable" } } },
				current,
			),
		).toBeUndefined();
		const recovered = { ...current.rates, "h3-max": { kind: "unavailable" } } as const;
		expect(pricingFeedConflict(current, { ...current, rates: recovered })).toBeUndefined();
	});

	test("ignores key order when comparing rates", () => {
		const current = decodePoyoPricingFeed(h3Fixture);
		if (!current) throw new Error("Invalid H3 fixture");
		const reordered = decodePoyoPricingFeed(
			JSON.parse(
				JSON.stringify({
					...h3Fixture,
					rates: {
						"h3-max": {
							resolutions: { "1080p": "32", "768p": "16", "480p": "10" },
							kind: "per-second-by-resolution",
						},
						"seedream-5.5": {
							perReference: "1.6",
							resolutions: { "2K": "7", "1.5K": "4", "1K": "4" },
							kind: "per-image-with-references",
						},
						"z-image": { credits: "2", kind: "per-request" },
					},
				}),
			),
		);
		if (!reordered) throw new Error("Invalid reordered fixture");
		expect(pricingFeedConflict(reordered, current)).toBeUndefined();
	});

	test("ignores key order when comparing ToAPIs feeds observed at the same time", () => {
		const current = decodeToapisPricingFeed(toapisFeed);
		const reversed = <T extends object>(value: T) =>
			Object.fromEntries(Object.entries(value).reverse()) as T;
		const reordered = decodeToapisPricingFeed(
			reversed({ ...toapisFeed, models: reversed(toapisFeed.models) }),
		);
		if (!current || !reordered) throw new Error("Invalid ToAPIs fixture");
		expect(pricingFeedConflict(reordered, current)).toBeUndefined();
	});

	test("bounds cache files at 256 KiB", async () => {
		const bytes = 256 * 1024 + 1;
		await writeCache(
			cachePath(),
			`${JSON.stringify({ checkedAt, feed: later })}${" ".repeat(bytes)}`,
		);
		expect<unknown>(await studio()).toEqual(bundled);
	});
});

describe("the Poyo.ai price basis", () => {
	const feed = decodePoyoPricingFeed(pair.feed);
	const basis = decodePoyoBasis(pair.basis);
	if (!feed || !basis) throw new Error("The basis fixture does not decode.");
	const now = Date.parse(feed.confirmedAt) + day;
	const checkedAt = new Date(now).toISOString();
	const found = queueRows.find(({ rateKey }) => rateKey === "gpt-4o-image");
	if (!found) throw new Error("gpt-4o-image is not a queue row.");
	const target = found;
	const zImage = {
		provider: "poyo",
		model: "z-image",
		operation: "generate",
		options: { size: "1:1" },
		sourceCount: 0,
		count: 1,
		retryLimit: 0,
	};
	const paths = () => ({
		cachePath: pricingCachePath(directory, "poyo"),
		bundledFeeds: { poyo: feed, "poyo-basis": basis },
	});
	const basisCache = () => poyoBasisPath(pricingCachePath(directory, "poyo"));
	/** What Review sees: the derived quote, and the verified Z-Image quote beside it. */
	async function quotes(options: Parameters<typeof loadLocalPoyoPricing>[1] = paths()) {
		const pricing = await loadLocalPoyoPricing(now, options);
		const feeds = { poyo: pricing.feed, poyoBasis: pricing.basis };
		return {
			pricing,
			derived: estimateDerivedPrice(feeds, target, {}, now).status,
			verified: estimatePrice(pricing.feed, zImage, now).status,
		};
	}
	const later = { ...feed, confirmedAt: iso(Date.parse(feed.confirmedAt) + 1000) };
	const laterBasis = { ...basis, feedSha256: poyoFeedSha256(later) };

	test("the basis sits beside the feed it pairs with", () => {
		expect(poyoBasisPath("/custom/cache/siluet/pricing/v1/poyo.json")).toBe(
			"/custom/cache/siluet/pricing/v1/poyo-basis.json",
		);
		expect(poyoBasisPairs(feed, basis)).toBe(true);
		expect(poyoBasisPairs(later, basis)).toBe(false);
	});

	test("a derived row quotes from the bundled pair", async () => {
		expect(await quotes()).toEqual({
			pricing: { feed, basis },
			derived: "known",
			verified: "known",
		});
	});

	test("a cached pair replaces the bundled pair, and a restart reads it again", async () => {
		await writeCache(pricingCachePath(directory, "poyo"), { checkedAt, feed: later });
		await writeCache(basisCache(), laterBasis);
		for (let run = 0; run < 2; run++) {
			expect(await quotes()).toEqual({
				pricing: { feed: later, basis: laterBasis },
				derived: "known",
				verified: "known",
			});
		}
	});

	test.each([
		["a missing bundled basis", () => ({ ...paths(), bundledFeeds: { poyo: feed } })],
		[
			"a bundled basis for another revision",
			() => ({
				...paths(),
				bundledFeeds: { poyo: feed, "poyo-basis": { ...basis, revision: "f".repeat(40) } },
			}),
		],
		[
			"a bundled basis for another body",
			() => ({
				...paths(),
				bundledFeeds: { poyo: feed, "poyo-basis": { ...basis, feedSha256: "f".repeat(64) } },
			}),
		],
	])("%s makes derived rates unknown while verified rates quote", async (_, options) => {
		const { pricing, derived, verified } = await quotes(options());
		expect(pricing).toEqual({ feed });
		expect([derived, verified]).toEqual(["unknown", "known"]);
	});

	test("a cached feed never pairs with the bundled basis", async () => {
		await writeCache(pricingCachePath(directory, "poyo"), { checkedAt, feed: later });
		// The bundled basis would pair with the cached feed if the sources could mix.
		const options = { ...paths(), bundledFeeds: { poyo: feed, "poyo-basis": laterBasis } };
		const { pricing, derived, verified } = await quotes(options);
		expect(pricing).toEqual({ feed: later });
		expect([derived, verified]).toEqual(["unknown", "known"]);
	});

	test("a refresh that stopped between the two files leaves derived rates unknown", async () => {
		// The new feed landed, and the basis beside it still pairs with the earlier feed.
		await writeCache(pricingCachePath(directory, "poyo"), { checkedAt, feed: later });
		await writeCache(basisCache(), basis);
		const { pricing, derived, verified } = await quotes();
		expect(pricing).toEqual({ feed: later });
		expect([derived, verified]).toEqual(["unknown", "known"]);
		await writeCache(basisCache(), "{");
		expect((await quotes()).pricing).toEqual({ feed: later });
	});

	test("a cached basis pairs up to the basis limit and not one byte more", async () => {
		await writeCache(pricingCachePath(directory, "poyo"), { checkedAt, feed: later });
		const json = JSON.stringify(laterBasis);
		const pad = (bytes: number) => `${json}${" ".repeat(bytes - json.length)}`;
		await writeCache(basisCache(), pad(poyoBasisByteLimit));
		expect((await quotes()).pricing).toEqual({ feed: later, basis: laterBasis });
		await writeCache(basisCache(), pad(poyoBasisByteLimit + 1));
		expect((await quotes()).pricing).toEqual({ feed: later });
	});

	test("Studio offers the basis only with the feed it pairs with", async () => {
		const bundled = decodePoyoPricingFeed(poyoBundle);
		if (!bundled) throw new Error("Invalid bundled feed");
		const confirmed = Date.parse(bundled.confirmedAt) + day;
		const at = confirmed + day;
		const cached = {
			...bundled,
			confirmedAt: iso(confirmed),
			rates: { ...bundled.rates, "gpt-4o-image": { kind: "per-request", credits: "4" } },
		};
		const cachedBasis = {
			revision: cached.revision,
			feedSha256: poyoFeedSha256(cached),
			digests: { "gpt-4o-image": target.basis },
		};
		await writeCache(pricingCachePath(directory, "poyo"), {
			checkedAt: new Date(at).toISOString(),
			feed: cached,
		});
		expect(await loadStudioPricingFeeds(at, directory)).toMatchObject({ poyo: cached });
		expect((await loadStudioPricingFeeds(at, directory)).poyoBasis).toBeUndefined();
		await writeCache(basisCache(), cachedBasis);
		const feeds = await loadStudioPricingFeeds(at, directory);
		expect(feeds).toMatchObject({ poyo: cached, poyoBasis: cachedBasis });
		expect(estimateDerivedPrice(feeds, target, {}, at)).toMatchObject({
			status: "known",
			perRequest: "4",
		});
	});

	test("the bundled basis pairs with the bundled feed and is embedded", async () => {
		const decoded = decodePoyoBasis(poyoBasisBundle);
		const bundledFeed = decodePoyoPricingFeed(poyoBundle);
		if (!decoded || !bundledFeed) throw new Error("The bundled pair does not decode.");
		expect(decoded.revision).toBe(bundledFeed.revision);
		expect(decoded.feedSha256).toBe(poyoFeedSha256(bundledFeed));
		const studio = await loadStudioPricingFeeds(Date.parse(poyoBundle.confirmedAt), directory);
		expect(studio.poyoBasis).toEqual(decoded);
	});

	test("the bundle pairs each collected rate with its reviewed operation", async () => {
		const at = Date.parse(poyoBundle.confirmedAt);
		const studio = await loadStudioPricingFeeds(at, directory);
		const digests: Readonly<Record<string, string>> = poyoBasisBundle.digests;
		const derived = [...queueRows.concat(poyoLayerRow), ...videoQueueRows];
		const bound = derived.filter(
			(row) =>
				row.rateKey !== null &&
				Object.hasOwn(digests, row.rateKey) &&
				digests[row.rateKey] === row.basis,
		);
		// Every rate the basis binds belongs to a pinned image or video row at the same digest.
		// Gemini Omni 1.1 also binds its price with a clip to its reference row's digest.
		const clip = "gemini-omni-1.1-flash:video-reference-to-video";
		expect(digests[clip]).toBe(digests["gemini-omni-1.1-flash:reference-to-video"]);
		expect([...bound.map((row) => row.rateKey), clip].sort()).toEqual(Object.keys(digests).sort());
		// Each row quotes at its preselected options, with the fewest references it sends.
		const status = (row: (typeof derived)[number]) => {
			const options = Object.fromEntries(
				row.fields.flatMap(({ wire, preselect }) =>
					preselect === undefined ? [] : [[wire, preselect]],
				),
			);
			// Runway guidance accepts a public link only. A local slot cannot be quoted.
			const runway =
				row.key.model === "runway-gen-4.5" && row.key.operation === "reference-to-video";
			const references =
				"references" in row && row.references
					? {
							[row.references.wire]: Array.from({ length: row.references.min }, (_, i) =>
								runway ? "https://example.com/kite.png" : slotPlaceholder(i + 1),
							),
						}
					: {};
			const input = {
				...options,
				...(((row.key.model === "hailuo-2.3" && row.key.operation === "text-to-video") ||
					((row.key.model === "kling-3.0-turbo/standard" ||
						row.key.model === "kling-o3/standard") &&
						row.key.operation === "first-frame-to-video") ||
					((row.key.model === "kling-3.0/standard" || row.key.model === "kling-o3/standard") &&
						row.key.operation === "first-and-last-frame-to-video")) && {
					prompt: "A kite moves",
					enable_safety_checker: false,
				}),
				...((row.key.model === "kling-4.5-preview" || row.key.model === "seedance-2.6") &&
					row.key.operation === "text-to-video" && { prompt: "A kite moves" }),
				// PixVerse checks the prompt and reference tags before quoting a mode.
				...(row.key.model === "pixverse-v7" &&
					row.key.operation !== "first-frame-to-video" && {
						prompt: row.key.operation === "reference-to-video" ? "@image1 moves" : "A kite moves",
					}),
				...references,
				...(runway && { prompt: "A kite moves", enable_safety_checker: false }),
				...((row.key.model === "kling-2.1/standard" || row.key.model === "hailuo-2.3") &&
					row.key.operation === "first-frame-to-video" && {
						prompt: "A kite moves",
						start_image_url: slotPlaceholder(1),
						enable_safety_checker: false,
					}),
				...("frames" in row &&
					row.frames?.[0]?.wire === "image_urls" && {
						image_urls: row.frames.map((_, i) => slotPlaceholder(i + 1)),
					}),
				...row.fixed,
				...(row.count !== null && { n: row.count }),
			};
			const request =
				row.key.operation === "localized-mask-image-edit" ? ideogramMask.submit(1).input : input;
			const quote = estimateDerivedPrice(studio, row, request, at);
			return quote.status === "unknown" && quote.advertisedSecondRate ? "rate-only" : quote.status;
		};
		// Flare's reserve, Ideogram's auto tier and Layerize's image cap quote a maximum.
		const maximum = bound
			.filter((row) => status(row) === "maximum")
			.map(({ key }) => `${key.model} ${key.operation}`);
		expect(maximum.sort()).toEqual([
			"gpt-image-2.5-flare text-to-image",
			"gpt-image-2.5-sunburst text-to-image",
			"gpt-image-2.6-flare text-to-image",
			"gpt-image-2.6-sunburst text-to-image",
			"ideogram-v4.6-edit localized-mask-image-edit",
			"ideogram-v4.6-edit reference-image-edit",
			"seedream-5.5-layerize image-layer-decomposition",
		]);
		// The Kling series starts at 8K (G16), but its published rate covers 2K without references
		// only, so its start quotes unknown (multi-output image sets spec, S9).
		const series = "kling-4.0-image:sequential-image-set";
		for (const row of bound.filter((row) => status(row) !== "maximum"))
			expect([row.rateKey, status(row)]).toEqual([
				row.rateKey,
				isPoyoHappyWan(row.key) ? "rate-only" : row.rateKey === series ? "unknown" : "known",
			]);
		// A row without a bundled rate needs an explicit disposition.
		const unquoted = derived
			.filter((row) => !bound.includes(row))
			.filter(({ key }) => unpricedFor(key.model, key.operation) === undefined)
			.map((row) => row.rateKey);
		expect(unquoted).toBeEmpty();
	});

	test("kling-4.0-image's 8K quotes the bundled table's cell on both operations, as the pinned billing states", async () => {
		const at = Date.parse(poyoBundle.confirmedAt);
		const studio = await loadStudioPricingFeeds(at, directory);
		// "n * resolution_credits[resolution] + reference_credits * (len(image_urls) + len(kling_elements))"
		const billing = pinned.entries.find(({ model_id }) => model_id === "kling-4.0-image")?.billing;
		const per8K = billing?.resolution_credits?.["8K"];
		const perReference = billing?.reference_credits;
		if (per8K === undefined || perReference === undefined)
			throw new Error("The pinned kling-4.0-image billing has no 8K or reference credits.");
		expect([per8K, perReference]).toEqual([32, 1]);
		const quoteAt8K = (operation: ImageQueueOperation, references: number) => {
			const row = queueRowFor({
				provider: "poyo",
				model: "kling-4.0-image",
				route: "POST /api/generate/submit",
				operation,
			}) as ImageQueueRow;
			const validated = validateDerivedDraft(row, {
				model: row.key.model,
				operation,
				prompt: "A glacier at noon",
				options: { resolution: "8K", size: "1:1" },
				...(row.references && {
					references: Array.from({ length: references }, (_, index) => ({
						kind: "url",
						url: `https://media.example.com/${index}.png`,
					})),
				}),
			});
			if (!validated.ok) throw new Error(`8K does not validate: ${JSON.stringify(validated)}`);
			const { input } = buildPoyoDerivedTemplate(row, validated.draft).body;
			expect(input).toMatchObject({ resolution: "8K" });
			return estimateDerivedPrice(studio, row, input, at);
		};
		expect(quoteAt8K("text-to-image", 0)).toMatchObject({
			status: "known",
			perRequest: String(per8K),
		});
		expect(quoteAt8K("reference-image-edit", 1)).toMatchObject({
			status: "known",
			perRequest: String(per8K + perReference),
		});
		expect(quoteAt8K("reference-image-edit", 10)).toMatchObject({
			status: "known",
			perRequest: String(per8K + 10 * perReference),
		});
	});
});
