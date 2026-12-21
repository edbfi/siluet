import { describe, expect, test } from "bun:test";
import bundledFeed from "../../../../pricing/v1/poyo.json";
import bundledBasis from "../../../../pricing/v1/poyo-basis.json";
import pinned from "../../../../scripts/media-catalog/sources/poyo-695a325.json";
import pair from "../../../../tests/fixtures/poyo-basis-pair.json";
import g7cFixture from "../../../../tests/fixtures/poyo-g7c.json";
import { g7cPricingCases } from "../../../../tests/fixtures/poyo-g7c-keys";
import { createDerivedDraft, validateDerivedDraft } from "../image-studio/derived";
import { derivedPricedInput } from "../image-studio/derived-request";
import { buildPoyoDerivedTemplate } from "../image-studio/poyo-derived";
import { poyoQueueRows as queueRows } from "../media-catalog/image-queue";
import type { ImageQueueRow, QueueField, QueuePrice } from "../media-catalog/queue-row";
import type { BilledTier } from "../media-catalog/schema";
import { estimateDerivedPrice, type PricedRow } from "./derived-estimate";
import { estimatePrice } from "./estimate";
import { pricingMaxAgeMs } from "./feed";
import type { PricingFeeds } from "./feeds";
import { decodePoyoBasis } from "./poyo-basis";
import { decodePoyoPricingFeed, type PoyoPricingFeed } from "./poyo-feed";

const feed = decodePoyoPricingFeed(pair.feed) as PoyoPricingFeed;
const basis = decodePoyoBasis(pair.basis);
if (!feed || !basis) throw new Error("The basis fixture does not decode.");
const feeds: PricingFeeds = { poyo: feed, poyoBasis: basis };
const now = Date.parse(feed.confirmedAt) + 1000;
const expiresAt = new Date(Date.parse(feed.confirmedAt) + pricingMaxAgeMs).toISOString();

function row(model: string): ImageQueueRow {
	const found = queueRows.find(({ rateKey }) => rateKey === model);
	if (!found) throw new Error(`${model} is not a queue row.`);
	return found;
}
const options = (target: ImageQueueRow, changes: Record<string, unknown> = {}) => ({
	...createDerivedDraft(target).options,
	...changes,
});
const quote = (target: ImageQueueRow, changes?: Record<string, unknown>, at = now, from = feeds) =>
	estimateDerivedPrice(from, target, options(target, changes), at);
const known = (perRequest: string) => ({
	status: "known",
	unit: "poyo_credit",
	perRequest,
	batch: perRequest,
	maxAttempts: 1,
	sourceDate: feed.sourceDate,
	revision: feed.revision,
	expiresAt,
});
const unknown = (reason: string) => ({ status: "unknown", reason, maxAttempts: 1 });
// The bundled feed and basis, which publish every queued row's rate.
const bundled = decodePoyoPricingFeed(bundledFeed) as PoyoPricingFeed;
const bundledFeeds: PricingFeeds = {
	poyo: bundled,
	poyoBasis: decodePoyoBasis(bundledBasis) ?? undefined,
};
const bundledAt = Date.parse(bundled.confirmedAt) + 1000;
const quoteBundled = (target: ImageQueueRow, changes?: Record<string, unknown>) =>
	quote(target, changes, bundledAt, bundledFeeds);
const knownBundled = (perRequest: string) => ({
	...known(perRequest),
	sourceDate: bundled.sourceDate,
	revision: bundled.revision,
	expiresAt: new Date(Date.parse(bundled.confirmedAt) + pricingMaxAgeMs).toISOString(),
});

test("a derived row quotes its exact rate while the basis binds the row's own digest", () => {
	expect<unknown>(quote(row("gpt-4o-image"))).toEqual(known("4"));
	expect<unknown>(quote(row("flux-3-klein"), { resolution: "1K" })).toEqual(known("1.8"));
	expect<unknown>(quote(row("flux-3-klein"), { resolution: "2K" })).toEqual(known("2.8"));
	expect<unknown>(quote(row("kling-o3-image"), { resolution: "2K" })).toEqual(known("3.5"));
});

test("a row without a rate key (an older projection) is unknown-price even beside its model's rate", () => {
	const text = row("gpt-4o-image");
	const edit: ImageQueueRow = {
		...text,
		key: { ...text.key, operation: "reference-image-edit" },
		rateKey: null,
	};
	expect<unknown>(quote(edit)).toEqual(unknown("rate-unavailable"));
});

test("a tier matches case-insensitively and after the collector's key normalisation", () => {
	const tiers = (
		resolutions: Record<string, string>,
		values: string[],
	): [ImageQueueRow, PricingFeeds] => {
		const target: ImageQueueRow = {
			...row("kling-o3-image"),
			fields: [{ wire: "resolution", kind: "enum", values, preselect: values[0] }],
		};
		const rates = {
			...feed.rates,
			"kling-o3-image": { kind: "per-request-by-resolution", resolutions },
		};
		return [target, { ...feeds, poyo: { ...feed, rates } as PoyoPricingFeed }];
	};
	const [upper, upperFeeds] = tiers({ "1080P": "5" }, ["1080p"]);
	expect<unknown>(quote(upper, {}, now, upperFeeds)).toEqual(known("5"));
	const [star, starFeeds] = tiers({ "480x832": "2" }, ["480*832"]);
	expect<unknown>(quote(star, {}, now, starFeeds)).toEqual(known("2"));
	const [other, otherFeeds] = tiers({ "1K": "2" }, ["2K"]);
	expect<unknown>(quote(other, {}, now, otherFeeds)).toEqual(unknown("unsupported-input"));
});

test("an unpaired, missing or unbound basis makes the derived rate unknown while verified rates quote", () => {
	const target = row("gpt-4o-image");
	const another = { ...basis, revision: "f".repeat(40) };
	const unbound = { ...basis, digests: { ...basis.digests, "gpt-4o-image": "f".repeat(64) } };
	// The same revision without the derived rate: its basis still names the row, but no rate quotes.
	const shipped = decodePoyoPricingFeed({
		...feed,
		rates: { "z-image": feed.rates["z-image"], "seedream-5.5": feed.rates["seedream-5.5"] },
	});
	const cases: [PricingFeeds, string][] = [
		[{ poyo: feed }, "rate-unavailable"],
		[{ poyo: feed, poyoBasis: another }, "rate-unavailable"],
		[{ poyo: feed, poyoBasis: unbound }, "rate-unavailable"],
		[{ poyo: shipped, poyoBasis: basis }, "rate-unavailable"],
		[{ poyoBasis: basis }, "missing-feed"],
	];
	for (const [from, reason] of cases) {
		expect<unknown>(quote(target, {}, now, from)).toEqual(unknown(reason));
		const zImage = {
			provider: "poyo",
			model: "z-image",
			operation: "generate",
			options: { size: "1:1" },
			sourceCount: 0,
			count: 1,
			retryLimit: 0,
		};
		if (from.poyo) expect(estimatePrice(from.poyo, zImage, now)).toMatchObject({ status: "known" });
	}
});

test("a gap, an expired feed and a clock before the source each stay unknown", () => {
	expect<unknown>(quote(row("flux-dev"))).toEqual(unknown("rate-unavailable"));
	expect<unknown>(quote(row("gpt-4o-image"), {}, Date.parse(expiresAt))).toEqual(
		unknown("expired-feed"),
	);
	expect<unknown>(quote(row("gpt-4o-image"), {}, Date.parse(feed.sourceDate) - 1)).toEqual(
		unknown("invalid-clock"),
	);
});

describe("tier dimensions, references by role and maximums (G7c)", () => {
	const g7c = decodePoyoPricingFeed(g7cFixture);
	if (!g7c) throw new Error("The G7c fixture must decode.");
	const at = Date.parse(g7c.confirmedAt) + 1000;
	const digest = "b".repeat(64);
	const expires = new Date(Date.parse(g7c.confirmedAt) + pricingMaxAgeMs).toISOString();
	const flareTier: BilledTier = {
		preset: "resolution",
		auto: "1K",
		custom: {
			upTo: [
				[1_572_864, "1K"],
				[4_194_304, "2K"],
			],
			above: "4K",
			resolution: "higher",
		},
		disputed: { resolution: "1K", pixelsAbove: 1_572_864 },
	};
	const ideogramTier: BilledTier = {
		preset: "2K",
		auto: "2K",
		custom: { upTo: [[4_194_304, "2K"]], above: "4K", resolution: "ignored" },
	};
	const ideogramEditTier: BilledTier = {
		...ideogramTier,
		auto: { atMost: "4K", only: { field: "quality", values: ["very_low"], tier: "2K" } },
	};
	const minimaxTier: BilledTier = {
		preset: "resolution",
		auto: "resolution",
		custom: { upTo: [[4_500_000, "2K"]], above: "4K", resolution: "ignored" },
	};
	const size = (billedTier: BilledTier): QueueField => ({
		wire: "size",
		kind: "enum",
		values: ["auto", "1:1", "16:9"],
		preselect: "1:1",
		billedTier,
	});
	const priced = (rateKey: string, price: QueuePrice, fields: QueueField[] = []): PricedRow => ({
		key: { provider: "poyo", model: rateKey.split(":")[0] },
		rateKey,
		basis: digest,
		price,
		fields,
	});
	const quoteOf = (row: PricedRow, input: Record<string, unknown>, when = at, digests?: object) =>
		estimateDerivedPrice(
			{
				poyo: g7c,
				poyoBasis: {
					revision: g7c.revision,
					feedSha256: "0".repeat(64),
					digests: (digests ?? { [row.rateKey as string]: digest }) as Record<string, string>,
				},
			},
			row,
			input,
			when,
		);
	const priceOf = (status: string, perRequest: string) => ({
		status,
		unit: "poyo_credit",
		perRequest,
		batch: perRequest,
		maxAttempts: 1,
		sourceDate: g7c.sourceDate,
		revision: g7c.revision,
		expiresAt: expires,
	});
	const flare = priced(
		"gpt-image-2.5-flare",
		{ dims: [{ tier: "size" }, "quality"], maximum: "reserve" },
		[size(flareTier)],
	);
	const urls = (count: number) =>
		Array.from({ length: count }, (_, index) => `https://cdn.example.test/${index}.png`);

	test("Flare quotes its reserve as a maximum at the billed tier, and its disputed sizes stay unknown", () => {
		expect<unknown>(quoteOf(flare, { size: "1:1", resolution: "1K", quality: "high" })).toEqual(
			priceOf("maximum", "10.58"),
		);
		expect<unknown>(
			quoteOf(flare, { size: "2560x1920", resolution: "2K", quality: "high" }),
		).toEqual(priceOf("maximum", "35.64"));
		expect<unknown>(quoteOf(flare, { size: "auto", resolution: "1K", quality: "max" })).toEqual(
			priceOf("maximum", "42.18"),
		);
		expect<unknown>(
			quoteOf(flare, { size: "2048x2048", resolution: "1K", quality: "high" }),
		).toEqual(unknown("unsupported-input"));
		expect<unknown>(quoteOf(flare, { size: "1:1", quality: "high" })).toEqual(
			unknown("unsupported-input"),
		);
	});

	test("a reference table adds its per-reference charge for each counted array's entries", () => {
		const grok = priced("grok-imagine-image-2.0:reference-image-edit", {
			dims: ["resolution", "quality"],
			references: ["image_urls"],
		});
		const input = { resolution: "2K", quality: "medium" };
		expect<unknown>(quoteOf(grok, { ...input, image_urls: urls(3) })).toEqual(
			priceOf("known", "22"),
		);
		// Repeated URLs count; guides in reference_image_urls are not billed.
		const repeated = [...urls(1), ...urls(1)];
		expect<unknown>(
			quoteOf(grok, { ...input, image_urls: repeated, reference_image_urls: urls(4) }),
		).toEqual(priceOf("known", "20"));
		expect<unknown>(quoteOf(grok, input)).toEqual(priceOf("known", "16"));
		expect<unknown>(quoteOf(grok, { ...input, image_urls: "https://cdn.example.test/a" })).toEqual(
			unknown("unsupported-input"),
		);
		const kling = priced("kling-4.0-image:reference-image-edit", {
			dims: ["resolution"],
			references: ["image_urls", "kling_elements"],
		});
		expect<unknown>(quoteOf(kling, { resolution: "4K", image_urls: urls(10) })).toEqual(
			priceOf("known", "29"),
		);
		expect<unknown>(
			quoteOf(kling, { resolution: "2K", image_urls: urls(1), kling_elements: [{}, {}] }),
		).toEqual(priceOf("known", "16"));
		const minimax = priced(
			"minimax-h3-image:reference-image-edit",
			{ dims: [{ tier: "size" }], references: ["image_urls"] },
			[size(minimaxTier)],
		);
		expect<unknown>(
			quoteOf(minimax, { size: "1:1", resolution: "2K", image_urls: urls(16) }),
		).toEqual(priceOf("known", "11.2"));
		expect<unknown>(
			quoteOf(minimax, { size: "3000x2000", resolution: "1K", image_urls: urls(1) }),
		).toEqual(priceOf("known", "11.7"));
	});

	test.each(["ideogram-v4.5-edit", "ideogram-v4.6-edit"])(
		"%s never quotes ordinary edit rates for a mask or automatic context",
		(model) => {
			const edit = row(`${model}:reference-image-edit`);
			const request = buildPoyoDerivedTemplate(edit, createDerivedDraft(edit, "Restyle"));
			for (const [field, value] of [
				["mask_url", urls(1)[0]],
				["context_window", "auto"],
			] as const) {
				const input = { ...request.body.input, [field]: value };
				const priced = derivedPricedInput({ ...request, body: { model, input } });
				expect<unknown>(estimateDerivedPrice(bundledFeeds, edit, priced, bundledAt)).toEqual(
					unknown("unsupported-input"),
				);
			}
		},
	);

	test("ideogram-v4.6-edit quotes auto as at most its 4K cell, except very_low at 2K", () => {
		const edit = priced(
			"ideogram-v4.6-edit:reference-image-edit",
			{ dims: [{ tier: "size" }, "quality"] },
			[size(ideogramEditTier)],
		);
		expect<unknown>(quoteOf(edit, { size: "auto", quality: "high" })).toEqual(
			priceOf("maximum", "120"),
		);
		expect<unknown>(quoteOf(edit, { size: "auto", quality: "very_low" })).toEqual(
			priceOf("known", "1.6"),
		);
		expect<unknown>(
			quoteOf(edit, { size: "1:1", quality: "medium", reference_image_urls: urls(4) }),
		).toEqual(priceOf("known", "12"));
		const text = priced("ideogram-v4.6", { dims: [{ tier: "size" }, "quality"] }, [
			size(ideogramTier),
		]);
		expect<unknown>(quoteOf(text, { size: "2560x2048", quality: "high" })).toEqual(
			priceOf("known", "40"),
		);
		expect<unknown>(quoteOf(text, { size: "2560x2048", quality: "very_low" })).toEqual(
			unknown("unsupported-input"),
		);
	});

	describe("a count is a billed quantity (multi-output image sets spec)", () => {
		const sized = [{ tier: "size" }, "quality"] as const;
		const refunded = { refunded: true } as const;
		const text = priced("ideogram-v4.6", { dims: [...sized], count: refunded }, [
			size(ideogramTier),
		]);
		const images = (status: string, perRequest: string, count: number, each: string) => ({
			...priceOf(status, perRequest),
			images: { count, each },
		});

		test("Ideogram 4.6 quotes N × its cell as at most, since undelivered images are refunded", () => {
			expect<unknown>(quoteOf(text, { size: "1:1", quality: "medium", n: 1 })).toEqual(
				priceOf("known", "12"),
			);
			expect<unknown>(quoteOf(text, { size: "1:1", quality: "medium" })).toEqual(
				priceOf("known", "12"),
			);
			expect<unknown>(quoteOf(text, { size: "1:1", quality: "medium", n: 3 })).toEqual(
				images("maximum", "36", 3, "12"),
			);
			expect<unknown>(quoteOf(text, { size: "2560x2048", quality: "high", n: 8 })).toEqual(
				images("maximum", "320", 8, "40"),
			);
			// The edit's auto is already a maximum; N multiplies it.
			const edit = priced(
				"ideogram-v4.6-edit:reference-image-edit",
				{ dims: [...sized], count: refunded },
				[size(ideogramEditTier)],
			);
			expect<unknown>(quoteOf(edit, { size: "auto", quality: "high", n: 2 })).toEqual(
				images("maximum", "240", 2, "120"),
			);
		});

		test("a count binding without a refund quotes N as known", () => {
			const plain = priced("ideogram-v4.6", { dims: [...sized], count: {} }, [size(ideogramTier)]);
			expect<unknown>(quoteOf(plain, { size: "1:1", quality: "low", n: 4 })).toEqual(
				images("known", "24", 4, "6"),
			);
		});

		test("a rate that does not read n quotes one image and is unknown above it", () => {
			const unbound = priced("ideogram-v4.6", { dims: [...sized] }, [size(ideogramTier)]);
			expect<unknown>(quoteOf(unbound, { size: "1:1", quality: "medium", n: 1 })).toEqual(
				priceOf("known", "12"),
			);
			expect<unknown>(quoteOf(unbound, { size: "1:1", quality: "medium", n: 2 })).toEqual(
				unknown("count-unpriced"),
			);
			// A fixed per-request rate never reads n.
			expect<unknown>(quote(row("gpt-4o-image"), { n: 2 })).toEqual(unknown("count-unpriced"));
		});

		test("the shipped per-image kind reads n through Flux 3 Klein's count binding", () => {
			// `n * resolution_credits[resolution]`, and its `n` text states no refund: known.
			for (const model of ["flux-3-klein", "flux-3-klein-edit:reference-image-edit"]) {
				expect(row(model).price).toEqual({ dims: [], count: {} });
				expect<unknown>(quoteBundled(row(model), { resolution: "1K", n: 2 })).toEqual({
					...knownBundled("3.6"),
					images: { count: 2, each: "1.8" },
				});
				expect<unknown>(quoteBundled(row(model), { resolution: "4K", n: 4 })).toEqual({
					...knownBundled("28.8"),
					images: { count: 4, each: "7.2" },
				});
				expect<unknown>(quoteBundled(row(model), { resolution: "4K", n: 5 })).toEqual(
					unknown("unsupported-input"),
				);
			}
		});

		test("a count-only binding reads n on the per-image tier alone", () => {
			// On a fixed per-request rate it is no binding the rate agrees with.
			const fixed = { ...row("gpt-4o-image"), price: { dims: [], count: {} } };
			expect<unknown>(quote(fixed, { n: 1 })).toEqual(unknown("rate-unavailable"));
			// A count-only binding with anything else bound is not count-only.
			const klein = row("flux-3-klein");
			for (const price of [
				{ dims: ["resolution"], count: {} },
				{ dims: [], count: {}, references: ["image_urls"] },
			] as QueuePrice[])
				expect<unknown>(quote({ ...klein, price }, { resolution: "1K", n: 2 })).toEqual(
					unknown("rate-unavailable"),
				);
		});

		test("Kling O1 Image Edit and Kling O3 Image quote their tier for one image and nothing above it (S6)", () => {
			// Catalog `ec73207`: `resolution_credits[resolution]` per `request`, 3.5 at 1K and 2K and 7
			// at 4K, while the `n` text and the model pages say billing follows `n`: disputed, so no
			// count binding reads `n`.
			const cases = [
				["kling-o1-image-edit:reference-image-edit", { "1K": "3.5", "2K": "3.5" }],
				["kling-o3-image", { "1K": "3.5", "2K": "3.5", "4K": "7" }],
				["kling-o3-image-edit:reference-image-edit", { "1K": "3.5", "2K": "3.5", "4K": "7" }],
			] as const;
			for (const [rateKey, tiers] of cases) {
				const target = row(rateKey);
				expect([rateKey, target.price]).toEqual([rateKey, undefined]);
				for (const [resolution, credits] of Object.entries(tiers)) {
					expect<unknown>([rateKey, quoteBundled(target, { resolution, n: 1 })]).toEqual([
						rateKey,
						knownBundled(credits),
					]);
					for (const n of [2, 9])
						expect<unknown>([rateKey, n, quoteBundled(target, { resolution, n })]).toEqual([
							rateKey,
							n,
							unknown("count-unpriced"),
						]);
				}
				for (const n of [0, 10, 2.5])
					expect<unknown>([rateKey, n, quoteBundled(target, { n })]).toEqual([
						rateKey,
						n,
						unknown("unsupported-input"),
					]);
				// No feed can price N here, so a missing or expired one never hides that reason.
				const expired = bundledAt + pricingMaxAgeMs;
				expect<unknown>(quote(target, { n: 2 }, expired, bundledFeeds)).toEqual(
					unknown("count-unpriced"),
				);
				expect<unknown>(quote(target, { n: 2 }, bundledAt, {})).toEqual(unknown("count-unpriced"));
			}
		});

		test("GPT-4o Image and GPT Image 1.5 quote their fixed rate for one image and nothing above it (S4)", () => {
			const cases = [
				["gpt-4o-image", "4"],
				["gpt-4o-image:reference-image-edit", "4"],
				["gpt-4o-image-edit:reference-image-edit", "4"],
				["gpt-image-1.5", "2"],
				["gpt-image-1.5:reference-image-edit", "2"],
				["gpt-image-1.5-edit:reference-image-edit", "2"],
			] as const;
			for (const [rateKey, credits] of cases) {
				const target = row(rateKey);
				// Catalog `ec73207`: `fixed` per `request`, with no count binding to read `n`.
				expect([rateKey, target.price]).toEqual([rateKey, undefined]);
				expect<unknown>([rateKey, quoteBundled(target, { n: 1 })]).toEqual([
					rateKey,
					knownBundled(credits),
				]);
				for (const n of [2, 3, 4])
					expect<unknown>([rateKey, n, quoteBundled(target, { n })]).toEqual([
						rateKey,
						n,
						unknown("count-unpriced"),
					]);
				for (const n of [0, 5, 2.5])
					expect<unknown>([rateKey, n, quoteBundled(target, { n })]).toEqual([
						rateKey,
						n,
						unknown("unsupported-input"),
					]);
				// No feed can price N here, so a missing or expired one never hides that reason.
				const expired = bundledAt + pricingMaxAgeMs;
				expect<unknown>(quote(target, { n: 2 }, expired, bundledFeeds)).toEqual(
					unknown("count-unpriced"),
				);
				expect<unknown>(quote(target, { n: 2 }, bundledAt, {})).toEqual(unknown("count-unpriced"));
				expect<unknown>(quote(target, { n: 1 }, expired, bundledFeeds)).toEqual(
					unknown("expired-feed"),
				);
				expect<unknown>(quote(target, { n: 1 }, bundledAt, {})).toEqual(unknown("missing-feed"));
			}
		});

		test("Wan 2.7 Image and Pro quote their fixed rate for one image and nothing above it (S7)", () => {
			// Disputed: the catalog charges 4.2 and 10.5 per request and the model page says "per
			// generation", while the schema says credits are "charged by image count". No total is
			// invented above one.
			const cases = [
				["wan-2.7-image", "4.2"],
				["wan-2.7-image:reference-image-edit", "4.2"],
				["wan-2.7-image-pro", "10.5"],
				["wan-2.7-image-pro:reference-image-edit", "10.5"],
			] as const;
			for (const [rateKey, credits] of cases) {
				const target = row(rateKey);
				expect([rateKey, target.price]).toEqual([rateKey, undefined]);
				expect<unknown>([rateKey, quoteBundled(target, { n: 1 })]).toEqual([
					rateKey,
					knownBundled(credits),
				]);
				for (const n of [2, 3, 4])
					expect<unknown>([rateKey, n, quoteBundled(target, { n })]).toEqual([
						rateKey,
						n,
						unknown("count-unpriced"),
					]);
				for (const n of [0, 5, 2.5])
					expect<unknown>([rateKey, n, quoteBundled(target, { n })]).toEqual([
						rateKey,
						n,
						unknown("unsupported-input"),
					]);
				// No feed can price N here, so a missing or expired one never hides that reason.
				const expired = bundledAt + pricingMaxAgeMs;
				expect<unknown>(quote(target, { n: 2 }, expired, bundledFeeds)).toEqual(
					unknown("count-unpriced"),
				);
				expect<unknown>(quote(target, { n: 2 }, bundledAt, {})).toEqual(unknown("count-unpriced"));
			}
		});

		test("Seedream 4, 4.5 and 5.0 Lite quote their fixed rate for one image and nothing above it (S5)", () => {
			// Disputed: the catalog charges 5 per request and the model pages say "per generation",
			// while the `n` text pre-deducts credits by the count. No total is invented above one.
			const cases = [
				["seedream-4", 15],
				["seedream-4-edit:reference-image-edit", 15],
				["seedream-4.5", 6],
				["seedream-4.5-edit:reference-image-edit", 6],
				["seedream-5.0-lite", 15],
				["seedream-5.0-lite-edit:reference-image-edit", 15],
			] as const;
			for (const [rateKey, max] of cases) {
				const target = row(rateKey);
				expect([rateKey, target.price]).toEqual([rateKey, undefined]);
				expect<unknown>([rateKey, quoteBundled(target, { n: 1 })]).toEqual([
					rateKey,
					knownBundled("5"),
				]);
				for (const n of [2, max])
					expect<unknown>([rateKey, n, quoteBundled(target, { n })]).toEqual([
						rateKey,
						n,
						unknown("count-unpriced"),
					]);
				for (const n of [0, max + 1, 2.5])
					expect<unknown>([rateKey, n, quoteBundled(target, { n })]).toEqual([
						rateKey,
						n,
						unknown("unsupported-input"),
					]);
				const expired = bundledAt + pricingMaxAgeMs;
				expect<unknown>(quote(target, { n: 2 }, expired, bundledFeeds)).toEqual(
					unknown("count-unpriced"),
				);
			}
		});

		test("references are charged once: n × cell + refs × perReference", () => {
			const grok = priced("grok-imagine-image-2.0:reference-image-edit", {
				dims: ["resolution", "quality"],
				references: ["image_urls"],
				count: {},
			});
			expect<unknown>(
				quoteOf(grok, { resolution: "2K", quality: "medium", image_urls: urls(2), n: 3 }),
			).toEqual({
				...images("known", "52", 3, "16"),
				images: { count: 3, each: "16", references: { count: 2, each: "2" } },
			});
			// One image states no images line; the references still charge once.
			expect<unknown>(
				quoteOf(grok, { resolution: "2K", quality: "medium", image_urls: urls(2), n: 1 }),
			).toEqual(priceOf("known", "20"));
		});

		test("Grok Imagine 2.0 and Ideogram 4.5 quote N from their projected count bindings", () => {
			const edit = row("grok-imagine-image-2.0:reference-image-edit");
			expect(edit.price?.count).toEqual({});
			expect<unknown>(
				quoteBundled(edit, {
					resolution: "1K",
					quality: "low",
					image_urls: urls(3),
					n: 4,
				}),
			).toEqual({
				...knownBundled("38"),
				images: { count: 4, each: "8", references: { count: 3, each: "2" } },
			});
			expect<unknown>(
				quoteBundled(row("grok-imagine-image-2.0"), { resolution: "2K", quality: "medium", n: 4 }),
			).toEqual({ ...knownBundled("64"), images: { count: 4, each: "16" } });
			expect<unknown>(quoteBundled(row("ideogram-v4.5"), { quality: "high", n: 8 })).toEqual({
				...knownBundled("352"),
				images: { count: 8, each: "44" },
			});
			expect<unknown>(
				quoteBundled(row("ideogram-v4.5-edit:reference-image-edit"), { quality: "very_low", n: 3 }),
			).toEqual({ ...knownBundled("4.8"), images: { count: 3, each: "1.6" } });
			// Neither page documents a refund: no "At most".
			for (const model of ["grok-imagine-image-2.0", "ideogram-v4.5"])
				expect(row(model).price?.count?.refunded).toBeUndefined();
		});

		test("Kling 4.0 text and edit quote N from their projected count bindings, references once", () => {
			// The bundled feed and basis publish both rows' rates: 2K 13, 4K 19, 8K 32 per image and 1
			// per reference on the edit (`n * resolution_credits[resolution] + reference_credits * …`).
			const poyo = decodePoyoPricingFeed(bundledFeed) as PoyoPricingFeed;
			const from: PricingFeeds = { poyo, poyoBasis: decodePoyoBasis(bundledBasis) ?? undefined };
			const at = Date.parse(poyo.confirmedAt) + 1000;
			const kling = (operation: string, changes: Record<string, unknown>) => {
				const target = queueRows.find(
					({ key }) => key.model === "kling-4.0-image" && key.operation === operation,
				) as ImageQueueRow;
				return estimateDerivedPrice(from, target, options(target, changes), at);
			};
			const quoted = (perRequest: string, count?: number, each?: string) => ({
				status: "known",
				perRequest,
				...(count && { images: { count, each } }),
			});
			const text = queueRows.find(({ rateKey }) => rateKey === "kling-4.0-image");
			expect(text?.price).toEqual({ dims: [], count: {} });
			expect<unknown>(kling("text-to-image", { n: 1 })).toMatchObject(quoted("32"));
			expect<unknown>(kling("text-to-image", { n: 9 })).toMatchObject(quoted("288", 9, "32"));
			expect<unknown>(kling("text-to-image", { resolution: "2K", n: 2 })).toMatchObject(
				quoted("26", 2, "13"),
			);
			// One reference charges once, not once per image: 9 × 32 + 1 × 1.
			const one = { image_urls: urls(1) };
			expect<unknown>(kling("reference-image-edit", { ...one, n: 9 })).toMatchObject(
				quoted("289", 9, "32"),
			);
			expect<unknown>(
				kling("reference-image-edit", { resolution: "4K", image_urls: urls(3), n: 2 }),
			).toMatchObject(quoted("41", 2, "19"));
			// No page documents a refund: never "At most". The series' 10 is not an independent count.
			for (const operation of ["text-to-image", "reference-image-edit"]) {
				expect(kling(operation, { ...one, n: 4 }).status).toBe("known");
				expect<unknown>(kling(operation, { ...one, n: 10 })).toEqual(unknown("unsupported-input"));
			}
		});

		test("a count that is not a whole number from 1 is unsupported", () => {
			for (const n of [0, -1, 1.5, "2", null, 16])
				expect<unknown>([n, quoteOf(text, { size: "1:1", quality: "medium", n })]).toEqual([
					n,
					unknown("unsupported-input"),
				]);
			// Above the model's own Images maximum, not just the set's.
			const exact: PricedRow = {
				...text,
				key: {
					provider: "poyo",
					model: "ideogram-v4.6",
					route: "POST /api/generate/submit",
					operation: "text-to-image",
				},
			};
			expect<unknown>(quoteOf(exact, { size: "1:1", quality: "medium", n: 8 })).toEqual(
				images("maximum", "96", 8, "12"),
			);
			expect<unknown>(quoteOf(exact, { size: "1:1", quality: "medium", n: 9 })).toEqual(
				unknown("unsupported-input"),
			);
		});

		test("a per-image rate with an Images field quotes N only with a count binding", () => {
			const imagesField: QueueField = {
				wire: "n",
				kind: "integer",
				min: 1,
				max: 4,
				preselect: 1,
			} as QueueField;
			const { price: _count, ...klein } = row("flux-3-klein");
			const offered = {
				...klein,
				fields: [...klein.fields.filter(({ wire }) => wire !== "n"), imagesField],
			};
			expect<unknown>(quote(offered, { resolution: "1K", n: 1 })).toEqual(known("1.8"));
			expect<unknown>(quote(offered, { resolution: "1K", n: 2 })).toEqual(
				unknown("count-unpriced"),
			);
		});
	});

	test("a binding that disagrees with its rate's kind is unavailable", () => {
		const input = { size: "1:1", resolution: "1K", quality: "high", image_urls: urls(1) };
		const cases: PricedRow[] = [
			// A maximum binding on an exact table, and a maximum table without one.
			priced("ideogram-v4.6", { dims: [{ tier: "size" }, "quality"], maximum: "reserve" }, [
				size(ideogramTier),
			]),
			priced("gpt-image-2.5-flare", { dims: [{ tier: "size" }, "quality"] }, [size(flareTier)]),
			// References without the reference kind, and the reference kind without references.
			priced("ideogram-v4.6", { dims: [{ tier: "size" }, "quality"], references: ["image_urls"] }, [
				size(ideogramTier),
			]),
			priced("grok-imagine-image-2.0:reference-image-edit", { dims: ["resolution", "quality"] }),
			// A tier dimension whose field states no billed tier.
			priced("ideogram-v4.6", { dims: [{ tier: "size" }, "quality"] }),
			// A row without a binding on any table kind.
			{
				key: { provider: "poyo", model: "gpt-image-2.5-flare" },
				rateKey: "gpt-image-2.5-flare",
				basis: digest,
				fields: [size(flareTier)],
			},
		];
		for (const row of cases)
			expect<unknown>([row.rateKey, quoteOf(row, input)]).toEqual([
				row.rateKey,
				unknown("rate-unavailable"),
			]);
	});

	test("a stale or foreign basis and an expired feed make a maximum unknown too", () => {
		const input = { size: "1:1", resolution: "1K", quality: "high" };
		expect<unknown>(quoteOf(flare, input, at, { "gpt-image-2.5-flare": "f".repeat(64) })).toEqual(
			unknown("rate-unavailable"),
		);
		expect<unknown>(quoteOf(flare, input, at, { "gpt-image-2.6-flare": digest })).toEqual(
			unknown("rate-unavailable"),
		);
		expect<unknown>(quoteOf(flare, input, Date.parse(expires))).toEqual(unknown("expired-feed"));
	});
});

// G7c's 29 operations quote, from the request body each builds, what Poyo.ai's pinned billing
// block computes, at every offered combination. The oracle reads the pinned blocks and imports
// nothing from the collector's forms or `billed-tier.ts`; each tier text it relies on is copied
// beside the function that applies it.
describe("every G7c operation quotes its pinned billing at each offered combination", () => {
	type Input = Readonly<Record<string, unknown>>;
	type Expected = { status: "known" | "maximum"; perRequest: string } | undefined;
	const billingOf = (model: string): unknown =>
		pinned.entries.find(({ model_id }) => model_id === model)?.billing;
	const at = (node: unknown, ...keys: unknown[]): unknown =>
		keys.reduce<unknown>(
			(value, key) =>
				value && typeof value === "object"
					? (value as Record<string, unknown>)[String(key)]
					: undefined,
			node,
		);
	const scale = 1_000_000n;
	/** A billing number times a whole count, in millionths of a credit. */
	const units = (rate: unknown, count: unknown = 1): bigint | undefined => {
		if (typeof rate !== "number" || typeof count !== "number") return;
		const [whole, fraction = ""] = String(rate).split(".");
		return (BigInt(whole) * scale + BigInt(fraction.padEnd(6, "0"))) * BigInt(count);
	};
	const text = (value: bigint) => {
		const whole = value / scale;
		const fraction = (value % scale).toString().padStart(6, "0").replace(/0+$/, "");
		return fraction ? `${whole}.${fraction}` : `${whole}`;
	};
	const total = (status: "known" | "maximum", ...parts: (bigint | undefined)[]): Expected =>
		parts.every((part) => part !== undefined)
			? { status, perRequest: text(parts.reduce<bigint>((sum, part) => sum + (part ?? 0n), 0n)) }
			: undefined;
	const pixels = (size: unknown) => {
		const match = /^(\d+)x(\d+)$/.exec(String(size));
		return match ? { width: Number(match[1]), height: Number(match[2]) } : undefined;
	};
	const count = (input: Input, wire: string) =>
		Array.isArray(input[wire]) ? (input[wire] as unknown[]).length : 0;
	const n = (input: Input) => input.n ?? 1;
	const order = ["1K", "2K", "4K"];

	// Flare and Sunburst docs (gpt-image-2-5-flare.md at dd8d7b91…fc73, read 2026-11-28): "Explicit
	// `size=auto` … is billed at the `1K` tier." "The billing tier follows total pixels (up to
	// 1,572,864 is `1K`, up to 4,194,304 is `2K`, larger is `4K`), or the selected `resolution` if
	// it is higher."
	const flareDocsTier = (input: Input) => {
		if (input.size === "auto") return "1K";
		const size = pixels(input.size);
		if (!size) return input.resolution;
		const area = size.width * size.height;
		const byPixels = area <= 1_572_864 ? "1K" : area <= 4_194_304 ? "2K" : "4K";
		return order.indexOf(String(input.resolution)) > order.indexOf(byPixels)
			? input.resolution
			: byPixels;
	};
	// The catalog's billing_resolution: "Uses resolution, except custom WIDTHxHEIGHT at 2K with
	// more than 4194304 pixels is billed at 4K. Preset aspect ratios use the requested tier.";
	// resolution: "auto size only supports 1K."
	const flareCatalogTier = (input: Input) => {
		if (input.size === "auto") return "1K";
		const size = pixels(input.size);
		if (size && input.resolution === "2K" && size.width * size.height > 4_194_304) return "4K";
		return input.resolution;
	};
	// gpt-image-2's schema: `size` "Images with `auto` or without a `size` parameter will always use
	// 1K resolution."; `resolution` "true 4K billing (4x credits) applies only to `16:9`, `9:16`,
	// `21:9`, or custom sizes with a 3840-pixel edge; other 4K selections are billed as 2K."
	const gptBillable = (input: Input) => {
		if (input.size === undefined || input.size === "auto") return "1K";
		const size = pixels(input.size);
		const true4K =
			["16:9", "9:16", "21:9"].includes(String(input.size)) ||
			(size !== undefined && Math.max(size.width, size.height) === 3840);
		return input.resolution === "4K" && !true4K ? "2K" : input.resolution;
	};
	// Ideogram v4.6 `size`: "auto and the ratio presets are always 2K. WIDTHxHEIGHT is 2K up to
	// 4194304 pixels, otherwise 4K." Its edit: "ratio presets are 2K. With auto, very_low is always
	// 2K; other auto edits … are quoted from the source image area (4K if it cannot be read)", and
	// "settled on the delivered images, never above the quote".
	const ideogramTier = (input: Input) => {
		const size = pixels(input.size);
		return size && size.width * size.height > 4_194_304 ? "4K" : "2K";
	};
	// MiniMax H3 billing_tier: "resolution (defaults to 2K) for ratio or auto size; custom
	// WIDTHxHEIGHT up to 4,500,000 pixels bills as 2K, larger bills as 4K".
	const minimaxTier = (input: Input) => {
		const size = pixels(input.size);
		if (!size) return input.resolution;
		return size.width * size.height <= 4_500_000 ? "2K" : "4K";
	};

	function oracle(model: string, operation: string, input: Input): Expected {
		const b = billingOf(model);
		const fixed = () => total("known", units(at(b, "credits")));
		if (operation === "image-background-removal" || operation === "image-translation")
			return fixed();
		switch (model) {
			case "gpt-image-2.5-flare":
			case "gpt-image-2.5-sunburst":
			case "gpt-image-2.6-flare":
			case "gpt-image-2.6-sunburst": {
				// The catalog and the docs disagree here (question 8): no quote departs from either.
				const tier = flareDocsTier(input);
				if (tier !== flareCatalogTier(input)) return;
				// "The quoted price_table amount is reserved and is the maximum charge."
				return total(
					"maximum",
					units(at(b, "price_table", tier, input.quality)),
					units(at(b, "input_image_credits"), count(input, "image_urls")),
				);
			}
			case "gpt-image-2":
			case "gpt-image-2-edit":
				return total("known", units(at(b, "price_table", input.quality, gptBillable(input))));
			case "ideogram-v4.6":
				return total(
					"known",
					units(at(b, "size_quality_credits", ideogramTier(input), input.quality), n(input)),
				);
			case "ideogram-v4.6-edit": {
				if (input.size === "auto" && input.quality !== "very_low")
					return total(
						"maximum",
						units(at(b, "size_quality_credits", "4K", input.quality), n(input)),
					);
				const tier = input.size === "auto" ? "2K" : ideogramTier(input);
				return total("known", units(at(b, "size_quality_credits", tier, input.quality), n(input)));
			}
			case "minimax-h3-image":
				return total(
					"known",
					units(at(b, "resolution_credits", minimaxTier(input))),
					units(at(b, "input_image_credits"), count(input, "image_urls")),
				);
			case "gpt-4o-image":
			case "gpt-4o-image-edit":
			case "gpt-image-1.5":
			case "gpt-image-1.5-edit":
			case "nano-banana-2-edit":
			case "seedream-4-edit":
			case "seedream-4.5-edit":
			case "seedream-5.0-lite-edit":
			case "wan-2.7-image":
			case "wan-2.7-image-pro":
				return fixed();
			case "kling-o1-image-edit":
			case "kling-o3-image-edit":
			case "nano-banana-pro-edit":
				return total("known", units(at(b, "resolution_credits", input.resolution)));
			case "flux-3-klein-edit":
				return total("known", units(at(b, "resolution_credits", input.resolution), n(input)));
			case "ideogram-v4.5-edit":
				return total("known", units(at(b, "quality_credits", input.quality), n(input)));
			case "grok-imagine-image-2.0":
				return total(
					"known",
					units(at(b, "price_table", input.resolution, input.quality), n(input)),
					units(at(b, "input_image_credits"), count(input, "image_urls")),
				);
			case "grok-imagine-image-quality": {
				// The formula's own literal: "… + reference_image_count * 2".
				const literal = Number(/\* (\d+)$/.exec(String(at(b, "formula")))?.[1]);
				return total(
					"known",
					units(at(b, "resolution_credits", input.resolution), n(input)),
					units(literal, count(input, "image_urls")),
				);
			}
			case "kling-4.0-image":
				return total(
					"known",
					units(at(b, "resolution_credits", input.resolution), n(input)),
					units(
						at(b, "reference_credits"),
						count(input, "image_urls") + count(input, "kling_elements"),
					),
				);
		}
		throw new Error(`The oracle has no rule for ${model} ${operation}.`);
	}

	// Custom sizes at each tier bound, one step either side, and the range ends.
	const customSizes: Readonly<Record<string, readonly string[]>> = {
		flare: ["1024x640", "1536x1008", "1536x1024", "1536x1040"].concat([
			"2048x2032",
			"2048x2048",
			"2048x2064",
			"3840x2160",
		]),
		ideogram: ["256x256", "2048x2016", "2048x2048", "2048x2080", "4096x4096"],
		minimax: ["1024x640", "2999x1500", "3000x1500", "3001x1500", "5000x4000"],
		gpt: ["1024x640", "2048x2048", "3840x2160", "2160x3840"],
		// "longest edge <=1024 is 1K, <=2048 is 2K, otherwise 4K", with the matching resolution.
		klein: ["256x256", "1024x1024", "1040x1024", "2048x2048", "2064x2048", "4096x4096"],
	};
	const familyOf = (model: string) =>
		/^gpt-image-2\.[56]/.test(model)
			? "flare"
			: model.startsWith("ideogram")
				? "ideogram"
				: model.startsWith("minimax")
					? "minimax"
					: model.startsWith("gpt-image-2")
						? "gpt"
						: model.startsWith("flux-3-klein")
							? "klein"
							: model;
	function options(row: ImageQueueRow): Record<string, unknown>[] {
		let drafts: Record<string, unknown>[] = [{}];
		for (const field of row.fields) {
			if (field.optional) continue;
			if (field.custom && !customSizes[familyOf(row.key.model)])
				throw new Error(`${row.key.model} offers custom sizes the sweep does not name.`);
			const values =
				field.kind === "boolean"
					? [false, true]
					: field.kind === "enum"
						? [
								...(field.values ?? []),
								...(field.custom ? customSizes[familyOf(row.key.model)] : []),
							]
						: [];
			if (!values.length) continue;
			drafts = drafts.flatMap((draft) =>
				values.map((value) => ({ ...draft, [field.wire]: value })),
			);
		}
		return drafts;
	}
	const urls = (from: number, length: number) =>
		Array.from({ length }, (_, index) => ({
			kind: "url" as const,
			url: `https://media.example.com/${from + index}.png`,
		}));
	const range = (min: number, max: number) =>
		Array.from({ length: max - min + 1 }, (_, index) => min + index);

	const g7c = decodePoyoPricingFeed(g7cFixture) as PoyoPricingFeed;
	const at7c = Date.parse(g7c.confirmedAt) + 1000;

	for (const [rateKey, minimumOffers, expectedStatuses] of g7cPricingCases) {
		test(rateKey, () => {
			const matches = queueRows.filter((candidate) => candidate.rateKey === rateKey);
			expect(matches).toHaveLength(1);
			const [row] = matches;
			const statuses = new Set<string>();
			const feeds: PricingFeeds = {
				poyo: g7c,
				poyoBasis: {
					revision: g7c.revision,
					feedSha256: "0".repeat(64),
					digests: { [rateKey]: row.basis },
				},
			};
			const start = createDerivedDraft(row, "A".repeat(row.prompt.min));
			const referenceSlots = row.references
				? range(row.references.min, row.references.max).map((count) => urls(1, count))
				: [[]];
			const guideSlots = row.guides
				? range(row.guides.min, row.guides.max).map((count) => urls(100, count))
				: [[]];
			let offered = 0;
			for (const chosen of options(row))
				for (const references of referenceSlots)
					for (const guides of guideSlots) {
						const validated = validateDerivedDraft(row, {
							...start,
							options: { ...start.options, ...chosen },
							...(row.references && { references }),
							...(row.guides && { guides }),
						});
						if (!validated.ok) continue;
						offered++;
						const { input } = buildPoyoDerivedTemplate(row, validated.draft).body;
						const expected = oracle(row.key.model, row.key.operation, input);
						const quote = estimateDerivedPrice(feeds, row, input, at7c);
						statuses.add(quote.status);
						expect([row.rateKey, input, quote]).toMatchObject([
							row.rateKey,
							input,
							expected ?? { status: "unknown", reason: "unsupported-input" },
						]);
					}
			expect(offered).toBeGreaterThanOrEqual(minimumOffers);
			expect([...statuses].sort()).toEqual([...expectedStatuses]);
		});
	}
});

test("G16's defaults quote from the bundled feed with one link reference on edits", () => {
	const bundled: PricingFeeds = {
		poyo: decodePoyoPricingFeed(bundledFeed) as PoyoPricingFeed,
		poyoBasis: decodePoyoBasis(bundledBasis) ?? undefined,
	};
	const at = Date.parse((bundled.poyo as PoyoPricingFeed).confirmedAt) + 1000;
	const start = (model: string, operation = "text-to-image") => {
		const target = queueRows.find(
			({ key }) => key.model === model && key.operation === operation,
		) as ImageQueueRow;
		const draft = createDerivedDraft(target, "A lighthouse at dusk");
		const references = target.references
			? { references: [{ kind: "url" as const, url: "https://media.example.com/a.png" }] }
			: {};
		const checked = validateDerivedDraft(target, { ...draft, ...references });
		if (!checked.ok) throw new Error(`${model} ${operation}: ${JSON.stringify(checked.errors)}`);
		return estimateDerivedPrice(
			bundled,
			target,
			buildPoyoDerivedTemplate(target, checked.draft).body.input,
			at,
		);
	};
	const credits = (model: string, operation?: string) => {
		const quote = start(model, operation);
		return quote.status === "unknown" ? quote.status : quote.perRequest;
	};
	expect(credits("kling-4.0-image")).toBe("32");
	expect(credits("kling-4.0-image", "reference-image-edit")).toBe("33");
	expect(credits("minimax-h3-image")).toBe("11.2");
	expect(credits("nano-banana-pro")).toBe("35");
	expect(credits("nano-banana-2")).toBe("8");
	expect(credits("gpt-image-2")).toBe("8");
	expect(credits("grok-imagine-image-2.0", "reference-image-edit")).toBe("18");
	expect(start("gpt-image-2.5-flare")).toMatchObject({ status: "maximum", perRequest: "35.64" });
	for (const model of ["mai-image-2.6", "mai-image-2.7", "mai-image-2.7-flash"])
		expect(credits(model)).toBe("unknown");
});
