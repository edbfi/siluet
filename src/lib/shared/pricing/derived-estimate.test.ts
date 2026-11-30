import { describe, expect, test } from "bun:test";
import pair from "../../../../tests/fixtures/poyo-basis-pair.json";
import g7cFixture from "../../../../tests/fixtures/poyo-v2-g7c.json";
import { createDerivedDraft } from "../image-studio/derived";
import { queueRows } from "../media-catalog/image-queue";
import type { ImageQueueRow, QueueField, QueuePrice } from "../media-catalog/queue-row";
import type { BilledTier } from "../media-catalog/schema";
import { estimateDerivedPrice, type PricedRow } from "./derived-estimate";
import { estimatePrice } from "./estimate";
import { decodePricingFeed, pricingMaxAgeMs } from "./feed";
import type { PricingFeeds } from "./feeds";
import { decodePoyoBasis } from "./poyo-basis";
import { decodePoyoV2Feed, type PoyoPricingFeedV2 } from "./poyo-feed";

const feed = decodePoyoV2Feed(pair.feed) as PoyoPricingFeedV2;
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

test("a derived row quotes its exact rate while the basis binds the row's own digest", () => {
	expect<unknown>(quote(row("gpt-4o-image"))).toEqual(known("4"));
	expect<unknown>(quote(row("flux-3-klein"), { resolution: "1K" })).toEqual(known("1.8"));
	expect<unknown>(quote(row("flux-3-klein"), { resolution: "2K" })).toEqual(known("2.8"));
	expect<unknown>(quote(row("kling-o3-image"), { resolution: "2K" })).toEqual(known("3.5"));
});

test("a row without a rate key, such as an edit, is unknown-price even beside its model's rate", () => {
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
		return [target, { ...feeds, poyo: { ...feed, rates } as PoyoPricingFeedV2 }];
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
	const v1 = decodePricingFeed({
		version: 1,
		provider: "poyo",
		revision: feed.revision,
		sourceDate: feed.sourceDate,
		rates: { "z-image": feed.rates["z-image"], "seedream-5.5": feed.rates["seedream-5.5"] },
	});
	const cases: [PricingFeeds, string][] = [
		[{ poyo: feed }, "rate-unavailable"],
		[{ poyo: feed, poyoBasis: another }, "rate-unavailable"],
		[{ poyo: feed, poyoBasis: unbound }, "rate-unavailable"],
		[{ poyo: v1, poyoBasis: basis }, "rate-unavailable"],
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
	const g7c = decodePoyoV2Feed(g7cFixture);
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
			{ rateKey: "gpt-image-2.5-flare", basis: digest, fields: [size(flareTier)] },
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
