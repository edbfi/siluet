import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import poyoBundle from "../../pricing/v1/poyo.json";
import poyoBundleBasis from "../../pricing/v1/poyo-basis.json";
import { videoQueueRows } from "../../src/lib/server/providers/poyo/video-queue";
import { poyoQueueRows as queueRows } from "../../src/lib/shared/media-catalog/image-queue";
import { estimateDerivedPrice } from "../../src/lib/shared/pricing/derived-estimate";
import { estimatePrice } from "../../src/lib/shared/pricing/estimate";
import { poyoBasisByteLimit } from "../../src/lib/shared/pricing/poyo-basis";
import type { PoyoPricingFeed } from "../../src/lib/shared/pricing/poyo-feed";
import h3Fixture from "../../tests/fixtures/h3-rate.json";
import pair from "../../tests/fixtures/poyo-basis-pair.json";
import { poyoFeed, sizedPoyoFeed } from "../../tests/fixtures/poyo-feed";
import { toapisRates, toapisSnapshot } from "../../tests/fixtures/toapis-feed";
import {
	canonicalJson,
	loadLocalPoyoPricing,
	loadLocalPricing,
	poyoBasisPath,
	poyoFeedSha256,
	pricingCachePath,
} from "./local-feed";
import {
	describeRefresh,
	encodeBasisCache,
	encodeCacheEntry,
	poyoBasisPricingUrl,
	poyoPricingFeedUrl,
	refreshPricingFeed,
	toapisPricingFeedUrl,
} from "./refresh";

const initial: PoyoPricingFeed = {
	provider: "poyo",
	revision: "a".repeat(40),
	sourceDate: "2026-11-19T00:00:00Z",
	confirmedAt: "2026-11-19T00:00:00Z",
	rates: {
		"z-image": { kind: "per-request", credits: "2.5" },
		"seedream-5.5": {
			kind: "per-image-with-references",
			resolutions: { "1K": "4", "1.5K": "4", "2K": "7" },
			perReference: "1.6",
		},
	},
};
const newer: PoyoPricingFeed = {
	...initial,
	revision: "b".repeat(40),
	sourceDate: "2026-11-20T00:00:00Z",
	confirmedAt: "2026-11-20T00:00:00Z",
	rates: { ...initial.rates, "z-image": { kind: "unavailable" } },
};
const checkedAt = "2026-11-21T15:00:00.000Z";
const nowMs = Date.parse(checkedAt);
let directory: string;
let bundledPath: string;
let cachePath: string;

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "siluet-pricing-"));
	bundledPath = join(directory, "bundled.json");
	cachePath = join(directory, "local", "poyo.json");
	await writeFile(bundledPath, JSON.stringify(initial));
});

afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

function poyoPaths() {
	return { bundledPath, cachePath };
}

function refresh(
	fetchFeed: (url: string, init: RequestInit) => Promise<Response>,
	timeoutMs?: number,
) {
	return refreshPricingFeed({ ...poyoPaths(), fetchFeed, now: () => nowMs, timeoutMs });
}

/** Serve the feed from `reply` with no price basis published beside it. */
function withoutBasis(reply: (url: string, init: RequestInit) => Promise<Response>) {
	return async (url: string, init: RequestInit) =>
		url === poyoBasisPricingUrl
			? new Response("404: Not Found", { status: 404 })
			: reply(url, init);
}

function jsonResponse(value: unknown) {
	return withoutBasis(async () => Response.json(value));
}

describe("opt-in pricing refresh", () => {
	test("checks the exact public URL once and writes the validated feed beside its check time", async () => {
		const requests: { url: string; init: RequestInit }[] = [];
		const result = await refresh(async (url, init) => {
			requests.push({ url, init });
			return jsonResponse(newer)(url, init);
		});
		expect(requests.map(({ url }) => url)).toEqual([poyoPricingFeedUrl, poyoBasisPricingUrl]);
		expect(requests[0]).toMatchObject({
			url: "https://raw.githubusercontent.com/edbfi/siluet/pricing-data/pricing/v1/poyo.json",
			init: { method: "GET", redirect: "error", credentials: "omit" },
		});
		expect(requests[1].init).toMatchObject({
			method: "GET",
			redirect: "error",
			credentials: "omit",
		});
		expect(result).toEqual({ status: "updated", checkedAt, feed: newer, cachePath });
		expect(JSON.parse(await readFile(cachePath, "utf8"))).toEqual({ checkedAt, feed: newer });
		expect(await readFile(bundledPath, "utf8")).toBe(JSON.stringify(initial));
		expect(await readdir(join(directory, "local"))).toEqual(["poyo.json"]);
	});

	test("refuses a cache path that resolves to the bundled feed", async () => {
		const alias = join(directory, "alias");
		await symlink(directory, alias);
		for (const collidingPath of [bundledPath, join(alias, "bundled.json")]) {
			await expect(
				refreshPricingFeed({
					...poyoPaths(),
					cachePath: collidingPath,
					fetchFeed: jsonResponse(newer),
					now: () => nowMs,
				}),
			).rejects.toThrow(/separate/i);
			expect(await readFile(bundledPath, "utf8")).toBe(JSON.stringify(initial));
		}
	});

	test("bootstraps an empty cache and refuses to overwrite an invalid cache without a baseline", async () => {
		await rm(bundledPath);
		await mkdir(join(directory, "local"));
		await writeFile(cachePath, "bad json");
		await expect(refresh(jsonResponse(newer))).rejects.toThrow(/invalid/i);
		expect(await readFile(cachePath, "utf8")).toBe("bad json");
		await rm(cachePath);
		expect(await refresh(jsonResponse(newer))).toMatchObject({ status: "updated", feed: newer });
	});

	test("preserves a source dated after the current clock", async () => {
		await refreshPricingFeed({
			...poyoPaths(),
			fetchFeed: jsonResponse({
				...newer,
				revision: "c".repeat(40),
				sourceDate: "2026-11-22T00:00:00Z",
				confirmedAt: "2026-11-22T00:00:00Z",
			}),
			now: () => Date.parse("2026-11-22T00:00:00Z"),
		});
		const saved = await readFile(cachePath, "utf8");
		await expect(refresh(jsonResponse(newer))).rejects.toThrow(/future/i);
		expect(await readFile(cachePath, "utf8")).toBe(saved);
		const selected = await loadLocalPricing(nowMs, poyoPaths());
		expect(
			estimatePrice(
				selected,
				{
					provider: "poyo",
					model: "z-image",
					operation: "generate",
					options: { size: "1:1" },
					sourceCount: 0,
					count: 1,
					retryLimit: 0,
				},
				nowMs,
			),
		).toMatchObject({ reason: "invalid-clock" });
	});

	test("records an unchanged check without moving the source date", async () => {
		await refresh(jsonResponse(newer));
		const nextCheckedAt = "2026-11-22T00:00:00.000Z";
		const result = await refreshPricingFeed({
			...poyoPaths(),
			fetchFeed: jsonResponse(newer),
			now: () => Date.parse(nextCheckedAt),
		});
		expect(result).toMatchObject({ status: "unchanged", checkedAt: nextCheckedAt, feed: newer });
		expect(JSON.parse(await readFile(cachePath, "utf8"))).toEqual({
			checkedAt: nextCheckedAt,
			feed: newer,
		});
	});

	test.each([
		{ name: "older feed", candidate: initial },
		{
			name: "different revision with the same date",
			candidate: { ...newer, revision: "c".repeat(40) },
		},
		{
			name: "changed rates on the same revision",
			candidate: { ...newer, rates: { ...newer.rates, "seedream-5.5": { kind: "unavailable" } } },
		},
		{
			name: "new date on a previously seen revision",
			candidate: {
				...initial,
				sourceDate: "2026-11-21T15:00:00Z",
				confirmedAt: "2026-11-21T15:00:00Z",
			},
		},
	])("preserves the cache on rollback or revision conflict from $name", async ({ candidate }) => {
		await refresh(jsonResponse(newer));
		const saved = await readFile(cachePath, "utf8");
		await expect(refresh(jsonResponse(candidate))).rejects.toThrow(/rollback|conflict/i);
		expect(await readFile(cachePath, "utf8")).toBe(saved);
		expect(await readdir(join(directory, "local"))).toEqual(["poyo.json"]);
	});

	test("rejects stale and future source dates before touching the cache", async () => {
		await refresh(jsonResponse(newer));
		const saved = await readFile(cachePath, "utf8");
		await expect(
			refresh(
				jsonResponse({
					...newer,
					sourceDate: "2026-11-22T00:00:00Z",
					confirmedAt: "2026-11-22T00:00:00Z",
				}),
			),
		).rejects.toThrow(/future/i);
		await expect(
			refresh(
				jsonResponse({
					...newer,
					sourceDate: "2026-10-22T15:00:00Z",
					confirmedAt: "2026-10-22T15:00:00Z",
				}),
			),
		).rejects.toThrow(/expired/i);
		expect(await readFile(cachePath, "utf8")).toBe(saved);
	});

	test("keeps the last good feed when the server fails, redirects, or returns invalid data", async () => {
		await refresh(jsonResponse(newer));
		const saved = await readFile(cachePath, "utf8");
		for (const reply of [
			async () => new Response("error", { status: 503 }),
			async () => Response.redirect("https://example.test/feed.json"),
			async () => new Response("{"),
			jsonResponse({ ...newer, rates: {} }),
		]) {
			await expect(refresh(reply)).rejects.toThrow();
			expect(await readFile(cachePath, "utf8")).toBe(saved);
		}
	});

	test("bounds declared and streamed bytes", async () => {
		await expect(
			refresh(
				withoutBasis(
					async () => new Response("x", { headers: { "content-length": String(128 * 1024) } }),
				),
			),
		).rejects.toThrow(/size/i);
		await expect(
			refresh(
				withoutBasis(
					async () =>
						new Response(
							new ReadableStream<Uint8Array>({
								start(controller) {
									for (let index = 0; index < 65; index++) controller.enqueue(new Uint8Array(1024));
									controller.close();
								},
							}),
						),
				),
			),
		).rejects.toThrow(/size/i);
		expect(await Bun.file(cachePath).exists()).toBe(false);
	});

	test("bounds a response that never completes its body", async () => {
		let cancelled = false;
		await expect(
			refresh(
				async () =>
					new Response(
						new ReadableStream<Uint8Array>({
							cancel() {
								cancelled = true;
							},
						}),
					),
				10,
			),
		).rejects.toThrow(/tim/i);
		expect(cancelled).toBe(true);
		expect(await Bun.file(cachePath).exists()).toBe(false);
	});

	test("keeps the last good cache readable after an interrupted write and permits a retry", async () => {
		await refresh(jsonResponse(newer));
		const lock = `${cachePath}.lock`;
		await mkdir(lock);
		await writeFile(join(directory, "local", ".feed-interrupted.tmp"), "partial");
		expect(await loadLocalPricing(nowMs, poyoPaths())).toEqual(newer);
		await expect(refresh(jsonResponse(newer))).rejects.toThrow(/locked.*rmdir.*empty/i);
		expect(await loadLocalPricing(nowMs, poyoPaths())).toEqual(newer);
		await rmdir(lock);
		expect(await refresh(jsonResponse(newer))).toMatchObject({ status: "unchanged" });
		expect(await loadLocalPricing(nowMs, poyoPaths())).toEqual(newer);
	});

	test("leaves the newer revision when an older refresh response finishes later", async () => {
		const { promise, resolve } = Promise.withResolvers<Response>();
		const pending = refresh(withoutBasis(() => promise));
		await refresh(jsonResponse(newer));
		resolve(Response.json(initial));
		await expect(pending).rejects.toThrow(/rollback/i);
		expect(await loadLocalPricing(nowMs, poyoPaths())).toEqual(newer);
	});
});

describe("offline local pricing selection", () => {
	test("resolves cache locations outside the checkout", () => {
		expect(pricingCachePath("/custom/cache")).toBe("/custom/cache/siluet/pricing/v1/poyo.json");
		expect(pricingCachePath("relative")).toBe(
			join(homedir(), ".cache", "siluet", "pricing", "v1", "poyo.json"),
		);
	});

	test("prefers the newer cache, falls back to bundled on malformed or rolled-back cache", async () => {
		const paths = poyoPaths();
		expect(await loadLocalPricing(nowMs, paths)).toEqual(initial);
		await refresh(jsonResponse(newer));
		expect(await loadLocalPricing(nowMs, paths)).toEqual(newer);
		for (const invalid of [
			"bad json",
			JSON.stringify({ checkedAt, feed: { ...newer, sourceDate: "2026-11-21T16:00:00Z" } }),
			JSON.stringify({ checkedAt: "2026-11-18T00:00:00Z", feed: newer }),
			JSON.stringify({ checkedAt, feed: { ...newer, sourceDate: "2026-11-18T00:00:00Z" } }),
			JSON.stringify({
				checkedAt,
				feed: { ...newer, sourceDate: initial.sourceDate, confirmedAt: initial.confirmedAt },
			}),
			JSON.stringify({ checkedAt, feed: { ...newer, revision: initial.revision } }),
		]) {
			await writeFile(cachePath, invalid);
			expect(await loadLocalPricing(nowMs, paths)).toEqual(initial);
		}
	});

	test("keeps expired feed provenance readable offline", async () => {
		const later = Date.parse("2026-12-21T00:00:00Z");
		expect(await loadLocalPricing(later, poyoPaths())).toEqual(initial);
	});
});

describe("PoYo client recovery", () => {
	const unavailable: PoyoPricingFeed = {
		...initial,
		rates: { ...initial.rates, "z-image": { kind: "unavailable" } },
	};

	test("accepts a recovered model on the same revision and keeps it against a downgrade", async () => {
		await writeFile(bundledPath, JSON.stringify(unavailable));
		expect(await refresh(jsonResponse(initial))).toMatchObject({ status: "updated" });
		expect(await loadLocalPricing(nowMs, poyoPaths())).toEqual(initial);
		await expect(refresh(jsonResponse(unavailable))).rejects.toThrow(/conflict/i);
		expect(await loadLocalPricing(nowMs, poyoPaths())).toEqual(initial);
	});

	test("rejects a same-revision recovery that also changes a known model", async () => {
		await writeFile(bundledPath, JSON.stringify(unavailable));
		await expect(
			refresh(
				jsonResponse({
					...initial,
					rates: { ...initial.rates, "seedream-5.5": { kind: "unavailable" } },
				}),
			),
		).rejects.toThrow(/conflict/i);
	});

	test("keeps the source revision as the rollback floor after correcting the device clock", async () => {
		await mkdir(join(directory, "local"));
		await writeFile(cachePath, JSON.stringify({ checkedAt: "2026-11-30T00:00:00Z", feed: newer }));
		expect(await loadLocalPricing(nowMs, poyoPaths())).toEqual(newer);
		await expect(refresh(jsonResponse(initial))).rejects.toThrow(/rollback/i);
		expect(await refresh(jsonResponse(newer))).toMatchObject({ status: "unchanged", checkedAt });
	});
});

describe("ToAPIs advertised pricing refresh", () => {
	test("keeps the bundled rates while no feed is published", async () => {
		expect(toapisPricingFeedUrl).toBe(
			"https://raw.githubusercontent.com/edbfi/siluet/pricing-data-toapis/pricing/v1/toapis.json",
		);
		const provider = "toapis";
		const publicBundle = join(directory, "bundled-toapis.json");
		const publicCache = pricingCachePath(join(directory, "cache-home"), provider);
		await writeFile(publicBundle, JSON.stringify(toapisRates));
		const requested: string[] = [];
		await expect(
			refreshPricingFeed({
				provider,
				bundledPath: publicBundle,
				cachePath: publicCache,
				now: () => nowMs,
				async fetchFeed(url) {
					requested.push(url);
					return new Response("404: Not Found", { status: 404 });
				},
			}),
		).rejects.toThrow(
			"ToAPIs rates are not published in a format this build reads; bundled rates stay in use.",
		);
		expect(requested).toEqual([toapisPricingFeedUrl]);
		expect(await Bun.file(publicCache).exists()).toBe(false);
	});

	test("uses its own public URL and cache and preserves the last good observation", async () => {
		const provider = "toapis";
		const publicBundle = join(directory, "bundled-toapis.json");
		const publicCache = pricingCachePath(join(directory, "cache-home"), provider);
		await writeFile(publicBundle, JSON.stringify(toapisRates));
		const paths = { provider, bundledPath: publicBundle, cachePath: publicCache } as const;
		const observation = { ...toapisRates, observedAt: "2026-11-21T10:00:00Z" };
		const result = await refreshPricingFeed({
			...paths,
			now: () => nowMs,
			async fetchFeed(url, init) {
				expect(url).toBe(toapisPricingFeedUrl);
				expect(init).toMatchObject({ method: "GET", redirect: "error", credentials: "omit" });
				expect(init.headers).toBeUndefined();
				return Response.json(observation);
			},
		});
		expect(result).toMatchObject({
			status: "updated",
			checkedAt,
			feed: { observedAt: observation.observedAt },
		});
		const saved = await readFile(publicCache, "utf8");
		for (const [bad, reason] of [
			[toapisRates, /rollback/i],
			[
				{ ...observation, conversion: { cacheAgeSeconds: 10, receiptDelaySeconds: 0 } },
				/conflict/i,
			],
			[
				{
					...observation,
					observedAt: "2026-11-21T11:00:00Z",
					conversion: { cacheAgeSeconds: 30 * 86400, receiptDelaySeconds: 0 },
				},
				/expired/i,
			],
			[initial, /format this build reads/i],
			[
				{ ...observation, observedAt: "2026-11-21T12:00:00Z", version: 2 },
				/format this build reads/i,
			],
		] as const) {
			await expect(
				refreshPricingFeed({
					...paths,
					fetchFeed: jsonResponse(bad),
					now: () => nowMs,
				}),
			).rejects.toThrow(reason);
			expect(await readFile(publicCache, "utf8")).toBe(saved);
		}
		expect(await loadLocalPricing(nowMs, paths)).toEqual(result.feed);
		expect(await Bun.file(cachePath).exists()).toBe(false);
	});
});

test("rejects newer ToAPIs wrappers over older model or conversion evidence", async () => {
	const provider = "toapis";
	const paths = { provider, bundledPath, cachePath } as const;
	await writeFile(bundledPath, JSON.stringify(toapisRates));
	const latest = {
		...toapisRates,
		observedAt: "2026-11-21T10:00:00Z",
		conversion: { cacheAgeSeconds: 30, receiptDelaySeconds: 0 },
	};
	await refreshPricingFeed({
		...paths,
		now: () => nowMs,
		fetchFeed: jsonResponse(latest),
	});
	const saved = await readFile(cachePath, "utf8");
	const later = { ...latest, observedAt: "2026-11-21T11:00:00Z" };
	const seedream = toapisSnapshot.models["doubao-seedream-5-5"];
	for (const feed of [
		{ ...later, conversion: { cacheAgeSeconds: 3631, receiptDelaySeconds: 0 } },
		{
			...later,
			models: { ...later.models, "doubao-seedream-5-5": { ...seedream, cacheAgeSeconds: 3601 } },
		},
	]) {
		await expect(
			refreshPricingFeed({ ...paths, now: () => nowMs, fetchFeed: jsonResponse(feed) }),
		).rejects.toThrow(/rollback/i);
		expect(await readFile(cachePath, "utf8")).toBe(saved);
	}
	const rolledBackPastBundle = {
		...later,
		conversion: { cacheAgeSeconds: 24 * 3600, receiptDelaySeconds: 0 },
	};
	await writeFile(cachePath, JSON.stringify({ checkedAt, feed: rolledBackPastBundle }));
	expect(await loadLocalPricing(nowMs, paths)).toMatchObject({
		provider,
		observedAt: toapisRates.observedAt,
	});
	expect(
		await refreshPricingFeed({
			...paths,
			now: () => nowMs,
			fetchFeed: jsonResponse({ ...latest, observedAt: "2026-11-21T12:00:00Z" }),
		}),
	).toMatchObject({ status: "updated", feed: { observedAt: "2026-11-21T12:00:00Z" } });
});

const notFound = Symbol("not published");

describe("confirmed PoYo refresh", () => {
	const refreshNow = Date.parse("2026-11-25T00:00:00Z");
	const refreshCheckedAt = new Date(refreshNow).toISOString();
	const bundledFeed = { ...poyoFeed, confirmedAt: poyoFeed.sourceDate };
	const confirmed = { ...poyoFeed, confirmedAt: "2026-11-24T13:30:00Z" };

	beforeEach(async () => {
		await writeFile(bundledPath, JSON.stringify(bundledFeed));
	});

	/** Serve `reply` as the feed and `basis` as its price basis, which is unpublished by default. */
	function refreshFeed(reply: unknown, at = refreshNow, basis: unknown = notFound) {
		const requests: string[] = [];
		const result = refreshPricingFeed({
			...poyoPaths(),
			now: () => at,
			async fetchFeed(url, init) {
				requests.push(url);
				expect(init).toMatchObject({ method: "GET", redirect: "error", credentials: "omit" });
				const body = url === poyoBasisPricingUrl ? basis : reply;
				if (body === notFound) return new Response("404: Not Found", { status: 404 });
				return body instanceof Response ? body : Response.json(body);
			},
		});
		return { result, requests };
	}

	test("fetches the published feed and caches it compactly", async () => {
		const { result, requests } = refreshFeed(confirmed);
		expect(await result).toEqual({
			status: "updated",
			checkedAt: refreshCheckedAt,
			feed: confirmed,
			cachePath: cachePath,
		});
		expect(requests).toEqual([
			"https://raw.githubusercontent.com/edbfi/siluet/pricing-data/pricing/v1/poyo.json",
			"https://raw.githubusercontent.com/edbfi/siluet/pricing-data/pricing/v1/poyo-basis.json",
		]);
		const saved = await readFile(cachePath, "utf8");
		expect(saved).toBe(`${JSON.stringify({ checkedAt: refreshCheckedAt, feed: confirmed })}\n`);
		expect(await loadLocalPricing(refreshNow, poyoPaths())).toEqual(confirmed);
	});

	test("reports a published feed in sorted key order as unchanged", async () => {
		const sorted = (value: unknown): unknown =>
			value && typeof value === "object"
				? Object.fromEntries(
						Object.entries(value)
							.sort(([a], [b]) => (a < b ? -1 : 1))
							.map(([key, field]) => [key, sorted(field)]),
					)
				: value;
		const published = sorted(bundledFeed);
		expect(JSON.stringify(published)).not.toBe(JSON.stringify(bundledFeed));
		expect(await refreshFeed(published).result).toMatchObject({
			status: "unchanged",
			feed: bundledFeed,
		});
	});

	test.each([
		["is not published", new Response("404: Not Found", { status: 404 })],
		["is in the earlier format", Response.json({ ...confirmed, version: 2 })],
	])("keeps the bundled rates when the feed %s, and never writes the cache", async (_, reply) => {
		await expect(refreshFeed(reply).result).rejects.toThrow(
			"Poyo.ai rates are not published in a format this build reads; bundled rates stay in use.",
		);
		expect(await Bun.file(cachePath).exists()).toBe(false);
		expect<unknown>(await loadLocalPricing(refreshNow, poyoPaths())).toEqual(bundledFeed);
	});

	test("stops on a server error without writing the cache", async () => {
		await expect(refreshFeed(new Response("error", { status: 503 })).result).rejects.toThrow(
			/HTTP 503/,
		);
		expect(await Bun.file(cachePath).exists()).toBe(false);
	});

	test.each([
		{
			name: "30 days old",
			feed: { ...poyoFeed, confirmedAt: "2026-11-25T00:00:00Z" },
			at: Date.parse("2026-12-25T00:00:00Z"),
			reason: /expired/i,
		},
		{
			name: "dated after the clock",
			feed: { ...poyoFeed, confirmedAt: "2026-11-25T00:00:01Z" },
			at: refreshNow,
			reason: /future/i,
		},
	])("rejects a confirmation $name before writing", async ({ feed, at, reason }) => {
		await refreshFeed(confirmed).result;
		const saved = await readFile(cachePath, "utf8");
		await expect(refreshFeed(feed, at).result).rejects.toThrow(reason);
		expect(await readFile(cachePath, "utf8")).toBe(saved);
	});

	test("rejects an older confirmation of the cached revision", async () => {
		await refreshFeed(confirmed).result;
		const saved = await readFile(cachePath, "utf8");
		await expect(refreshFeed(poyoFeed).result).rejects.toThrow(/rollback/i);
		expect(await readFile(cachePath, "utf8")).toBe(saved);
	});

	test("keeps a cache confirmed after the clock when the device clock steps back", async () => {
		await refreshFeed(confirmed).result;
		const saved = await readFile(cachePath, "utf8");
		const steppedBack = Date.parse("2026-11-24T00:00:00Z");
		await expect(refreshFeed(poyoFeed, steppedBack).result).rejects.toThrow(/future/i);
		expect(await readFile(cachePath, "utf8")).toBe(saved);
	});

	test.each([1, 4])(
		"refreshes a 64 KiB feed nested %i deep and rejects one byte more",
		async (depth) => {
			const largest = sizedPoyoFeed(64 * 1024, { depth });
			const body = `${JSON.stringify(largest)}\n`;
			expect(new TextEncoder().encode(body).byteLength).toBe(65_536);
			await expect(refreshFeed(new Response(body)).result).resolves.toMatchObject({
				status: "updated",
			});
			expect((await readFile(cachePath)).byteLength).toBeLessThan(256 * 1024);
			expect<unknown>(await loadLocalPricing(refreshNow, poyoPaths())).toEqual(largest);
			const saved = await readFile(cachePath, "utf8");
			const over = `${JSON.stringify(sizedPoyoFeed(64 * 1024 + 1, { depth }))}\n`;
			await expect(refreshFeed(new Response(over)).result).rejects.toThrow(/size/i);
			await expect(
				refreshFeed(new Response("x", { headers: { "content-length": "65537" } })).result,
			).rejects.toThrow(/size/i);
			expect(await readFile(cachePath, "utf8")).toBe(saved);
		},
	);

	test("refuses to serialise a cache entry the reader would reject", () => {
		const entry = { checkedAt: refreshCheckedAt, feed: confirmed };
		expect(encodeCacheEntry("poyo", entry)).toEndWith("}\n");
		const huge = { ...confirmed, revision: "x".repeat(256 * 1024) };
		expect(() => encodeCacheEntry("poyo", { ...entry, feed: huge })).toThrow(/size/i);
	});

	test("keeps an unfamiliar rate through refresh, cache and reread", async () => {
		await writeFile(
			bundledPath,
			JSON.stringify({ ...h3Fixture, confirmedAt: h3Fixture.sourceDate }),
		);
		const result = await refreshFeed(h3Fixture).result;
		expect(result).toMatchObject({ status: "updated" });
		expect(JSON.parse(await readFile(cachePath, "utf8")).feed).toEqual(h3Fixture);
		expect<unknown>(await loadLocalPricing(refreshNow, poyoPaths())).toEqual(h3Fixture);
	});

	describe("with its price basis", () => {
		const feed = { ...pair.feed, confirmedAt: "2026-11-24T13:30:00Z" };
		const basis = { ...pair.basis, feedSha256: poyoFeedSha256(feed as never) };
		const basisCache = () => poyoBasisPath(cachePath);
		// The feed each "replaces neither" case offers, and a basis that pairs with it.
		const nextFeed = { ...feed, confirmedAt: "2026-11-24T14:30:00Z" };
		const nextBasis = { ...basis, feedSha256: poyoFeedSha256(nextFeed as never) };
		const target = queueRows.find(({ rateKey }) => rateKey === "gpt-4o-image");
		if (!target) throw new Error("gpt-4o-image is not a queue row.");
		const zImage = {
			provider: "poyo",
			model: "z-image",
			operation: "generate",
			options: { size: "1:1" },
			sourceCount: 0,
			count: 1,
			retryLimit: 0,
		};
		/** What a Review after this point quotes: the derived row and verified Z-Image. */
		async function quotes() {
			const pricing = await loadLocalPoyoPricing(refreshNow, poyoPaths());
			const feeds = { poyo: pricing.feed, poyoBasis: pricing.basis };
			return [
				estimateDerivedPrice(feeds, target as never, {}, refreshNow).status,
				estimatePrice(pricing.feed, zImage, refreshNow).status,
			];
		}
		beforeEach(async () => {
			await writeFile(
				bundledPath,
				JSON.stringify({ ...pair.feed, confirmedAt: pair.feed.sourceDate }),
			);
		});

		test("the paired refresh prices requested seconds and the Grok start after a restart", async () => {
			const at = Date.parse(poyoBundle.confirmedAt);
			expect(await refreshFeed(poyoBundle, at, poyoBundleBasis).result).toMatchObject({
				status: "updated",
			});
			const pricing = await loadLocalPoyoPricing(at, poyoPaths());
			const feeds = { poyo: pricing.feed, poyoBasis: pricing.basis };
			for (const [model, perRequest] of [
				["magi-2", "70"],
				["kling-3.0-turbo/standard", "85"],
				["kling-3.0-turbo/pro", "110"],
			]) {
				const row = videoQueueRows.find(({ rateKey }) => rateKey === model);
				if (!row) throw new Error(model);
				expect(estimateDerivedPrice(feeds, row, { duration: 5 }, at)).toMatchObject({
					status: "known",
					perRequest,
				});
			}
			const grok = videoQueueRows.find(
				({ rateKey }) => rateKey === "grok-imagine-video-1.5:first-frame-to-video",
			);
			if (!grok) throw new Error("Missing Grok frame row");
			expect(
				estimateDerivedPrice(
					feeds,
					grok,
					{ duration: 15, resolution: "720p", image_urls: ["https://example.com/start.jpg"] },
					at,
				),
			).toMatchObject({ status: "known", perRequest: "377" });
		});

		test("fetches both files, caches the pair and quotes a derived row after a restart", async () => {
			const { result, requests } = refreshFeed(feed, refreshNow, basis);
			expect(await result).toMatchObject({ status: "updated", feed });
			expect(requests).toEqual([poyoPricingFeedUrl, poyoBasisPricingUrl]);
			expect(await readFile(basisCache(), "utf8")).toBe(`${canonicalJson(basis)}\n`);
			// Each load reads the cache afresh, as a restarted Studio does.
			expect(await quotes()).toEqual(["known", "known"]);
			expect(await quotes()).toEqual(["known", "known"]);
		});

		/** The basis, padded with JSON whitespace to exactly `bytes`. */
		const sized = (bytes: number) => {
			const json = JSON.stringify(basis);
			return `${json}${" ".repeat(bytes - new TextEncoder().encode(json).byteLength)}`;
		};

		/** A compact basis of exactly `bytes`, which the cache cannot hold once its LF is added. */
		const compact = (bytes: number, paired = basis) => {
			const digests: Record<string, string> = {};
			const length = () => JSON.stringify({ ...paired, digests }).length;
			// Each further digest costs its key plus 70 bytes; stop while the last can fill the rest.
			for (let i = 0; bytes - length() - (`m${i}`.length + 70) >= 71; i++)
				digests[`m${i}`] = "0".repeat(64);
			digests[`x${"x".repeat(bytes - length() - 71)}`] = "0".repeat(64);
			const json = JSON.stringify({ ...paired, digests });
			if (json.length !== bytes) throw new Error(`The compact basis is ${json.length} bytes.`);
			return json;
		};

		test("a basis of exactly the basis limit is read and cached", async () => {
			const { result } = refreshFeed(feed, refreshNow, new Response(sized(poyoBasisByteLimit)));
			expect(await result).toMatchObject({ status: "updated", feed });
			expect(await readFile(basisCache(), "utf8")).toBe(`${canonicalJson(basis)}\n`);
		});

		test("a basis the reader would refuse for its size is never cached", () => {
			const digests = Object.fromEntries(
				Array.from({ length: 500 }, (_, i) => [`m${i}`, "0".repeat(64)]),
			);
			expect(() => encodeBasisCache({ ...basis, digests })).toThrow(/size limit/);
			expect(encodeBasisCache(basis)).toBe(`${canonicalJson(basis)}\n`);
		});

		test("an unpublished basis refreshes the feed alone and drops the cached basis", async () => {
			await refreshFeed(feed, refreshNow, basis).result;
			const next = { ...feed, confirmedAt: "2026-11-24T14:30:00Z" };
			expect(await refreshFeed(next).result).toMatchObject({ status: "updated", feed: next });
			expect(await Bun.file(basisCache()).exists()).toBe(false);
			expect(await quotes()).toEqual(["unknown", "known"]);
		});

		test.each([
			["another revision", () => ({ ...basis, revision: "f".repeat(40) }), /does not pair/],
			["another body", () => ({ ...basis, feedSha256: "f".repeat(64) }), /does not pair/],
			["an invalid schema", () => ({ ...basis, digests: [] }), /invalid schema/],
			["a server error", () => new Response("error", { status: 503 }), /HTTP 503/],
			["one byte over the basis limit", () => new Response(sized(poyoBasisByteLimit + 1)), /size/],
			[
				"exactly the basis limit with no LF",
				() => new Response(compact(poyoBasisByteLimit, nextBasis)),
				/size limit/,
			],
		])("a basis with %s replaces neither cached file", async (_, reply, reason) => {
			await refreshFeed(feed, refreshNow, basis).result;
			const saved = [await readFile(cachePath, "utf8"), await readFile(basisCache(), "utf8")];
			await expect(refreshFeed(nextFeed, refreshNow, reply()).result).rejects.toThrow(reason);
			expect([await readFile(cachePath, "utf8"), await readFile(basisCache(), "utf8")]).toEqual(
				saved,
			);
			expect(await quotes()).toEqual(["known", "known"]);
		});

		test("a refresh interrupted between the two files leaves derived rates unknown", async () => {
			await refreshFeed(feed, refreshNow, basis).result;
			// The basis cannot be replaced, so the refresh stops after writing the feed.
			await rm(basisCache());
			await mkdir(join(basisCache(), "blocked"), { recursive: true });
			const next = { ...feed, confirmedAt: "2026-11-24T14:30:00Z" };
			const nextBasis = { ...basis, feedSha256: poyoFeedSha256(next as never) };
			await expect(refreshFeed(next, refreshNow, nextBasis).result).rejects.toThrow();
			expect(JSON.parse(await readFile(cachePath, "utf8")).feed).toEqual(next);
			expect(await quotes()).toEqual(["unknown", "known"]);
		});
	});

	test("reports the source, confirmation and expiry", async () => {
		const result = await refreshFeed(confirmed).result;
		expect(describeRefresh(result)).toBe(
			`Pricing updated at ${refreshCheckedAt}. Source 2026-11-19T13:42:30Z (${confirmed.revision}). Confirmed 2026-11-24T13:30:00Z. Rates expire 2026-12-24T13:30:00.000Z.`,
		);
		expect(describeRefresh({ ...result, feed: initial })).toBe(
			`Pricing updated at ${refreshCheckedAt}. Source ${initial.sourceDate} (${initial.revision}). Confirmed ${initial.confirmedAt}. Rates expire 2026-12-19T00:00:00.000Z.`,
		);
	});
});
