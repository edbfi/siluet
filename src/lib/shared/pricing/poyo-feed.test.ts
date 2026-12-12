import { describe, expect, test } from "bun:test";
import bundled from "../../../../pricing/v1/poyo.json";
import h3Fixture from "../../../../tests/fixtures/h3-rate.json";
import derivedFixture from "../../../../tests/fixtures/poyo-derived-rates.json";
import { poyoFeed } from "../../../../tests/fixtures/poyo-feed";
import g7cFixture from "../../../../tests/fixtures/poyo-g7c.json";
import { g7cRateKeys } from "../../../../tests/fixtures/poyo-g7c-keys";
import { canonicalJson } from "../../server/services/pricing/local-feed";
import { poyoQueueRows as queueRows } from "../media-catalog/image-queue";
import { estimateDerivedPrice } from "./derived-estimate";
import { estimatePrice, type PriceInput } from "./estimate";
import {
	decodePoyoPricingFeed,
	decodePoyoRate,
	decodeUnfamiliarRate,
	isPerSecondRate,
	isPriceTableRate,
	isTierRate,
	poyoFeedExpiryMs,
	poyoTierKey,
} from "./poyo-feed";

const day = 24 * 60 * 60 * 1000;

function withRates(rates: Record<string, unknown>) {
	return { ...poyoFeed, rates: { ...poyoFeed.rates, ...rates } };
}

function nested(depth: number): unknown {
	return depth === 0 ? "1" : { level: nested(depth - 1) };
}

test("the bundled feed decodes unchanged", () => {
	expect<unknown>(decodePoyoPricingFeed(bundled)).toEqual(bundled);
	expect(Date.parse(bundled.confirmedAt)).toBeGreaterThanOrEqual(Date.parse(bundled.sourceDate));
});

test("a feed quotes its rates until 30 days after its confirmation", () => {
	const feed = decodePoyoPricingFeed(poyoFeed);
	expect<unknown>(feed).toEqual(poyoFeed);
	const now = Date.parse(poyoFeed.confirmedAt) + day;
	const zImage: PriceInput = {
		provider: "poyo",
		model: "z-image",
		operation: "generate",
		options: { size: "1:1" },
		sourceCount: 0,
		count: 2,
		retryLimit: 1,
	};
	const seedream = { ...zImage, model: "seedream-5.5", options: { resolution: "2K" } };
	for (const [input, perRequest] of [
		[zImage, "2"],
		[{ ...seedream, operation: "edit", sourceCount: 2 }, "10.2"],
	] as const) {
		expect(estimatePrice(feed, input, now)).toMatchObject({
			status: "known",
			perRequest,
			expiresAt: new Date(Date.parse(poyoFeed.confirmedAt) + 30 * day).toISOString(),
		});
	}
});

describe("PoYo pricing feed", () => {
	test("decodes the two-model feed with its confirmation", () => {
		expect(decodePoyoPricingFeed(JSON.parse(JSON.stringify(poyoFeed)))).toEqual(poyoFeed);
		expect(decodePoyoPricingFeed(poyoFeed)).toEqual(poyoFeed);
		// The format published before 2026-12-04 carried a version; a build now treats it as absent.
		expect(decodePoyoPricingFeed({ ...poyoFeed, version: 2 })).toBeUndefined();
	});

	test("accepts catalog model IDs with slashes and dots", () => {
		const rate = { kind: "per-request", credits: "3" };
		const decoded = decodePoyoPricingFeed(
			withRates({ "kling-2.1/pro": rate, "kling-3.0/4K": rate }),
		);
		expect(decoded?.rates["kling-2.1/pro"]).toEqual(rate);
		expect(decoded?.rates["kling-3.0/4K"]).toEqual(rate);
	});

	test.each(["z-image", "seedream-5.5"])("rejects a feed missing %s", (model) => {
		const rates: Record<string, unknown> = { ...poyoFeed.rates };
		delete rates[model];
		expect(decodePoyoPricingFeed({ ...poyoFeed, rates })).toBeUndefined();
	});

	test("preserves an unfamiliar rate and serialises it unchanged", () => {
		const fixture = {
			...h3Fixture,
			rates: { ...h3Fixture.rates, "kling-3": { kind: "tiered-by-mode", modes: { pro: "9" } } },
		};
		const decoded = decodePoyoPricingFeed(JSON.parse(JSON.stringify(fixture)));
		expect<unknown>(decoded).toEqual(fixture);
		expect(JSON.parse(JSON.stringify(decoded))).toEqual(fixture);
		expect(Object.getPrototypeOf(decoded?.rates["kling-3"])).toBeNull();
	});

	test("decodes the H3 per-second rate as a known kind", () => {
		const decoded = decodePoyoPricingFeed(JSON.parse(JSON.stringify(h3Fixture)));
		expect<unknown>(decoded).toEqual(h3Fixture);
		const rate = decoded?.rates["h3-max"];
		expect(rate && isPerSecondRate(rate)).toBe(true);
		if (!rate || !isPerSecondRate(rate)) throw new Error("Expected a per-second rate.");
		expect(Object.getPrototypeOf(rate.resolutions)).toBeNull();
		expect(
			decodePoyoPricingFeed(withRates({ "h3-max": { ...rate, resolutions: { "1080p": "32" } } })),
		).toBeDefined();
	});

	test.each([
		{ kind: "per-second-by-resolution", resolutions: {} },
		{ kind: "per-second-by-resolution", resolutions: { "480p": "0" } },
		{ kind: "per-second-by-resolution", resolutions: { "480p": "-1" } },
		{ kind: "per-second-by-resolution", resolutions: { "480p": 10 } },
		{ kind: "per-second-by-resolution", resolutions: { "4K": "10" } },
		{ kind: "per-second-by-resolution", resolutions: { "48p": "10" } },
		{ kind: "per-second-by-resolution", resolutions: { "480p": { a: "1" } } },
		{ kind: "per-second-by-resolution", resolutions: { "480p": "10" }, extra: "1" },
		{ kind: "per-second-by-resolution", rates: { "480p": "10" } },
		{
			kind: "per-second-by-resolution",
			resolutions: Object.fromEntries(
				Array.from({ length: 9 }, (_, index) => [`${100 + index}p`, "1"]),
			),
		},
	])("a malformed h3-max rejects the feed %#", (rate) => {
		expect(decodePoyoPricingFeed(withRates({ "h3-max": rate }))).toBeUndefined();
	});

	test("accepts unfamiliar rates up to four objects deep with shared decimal bounds", () => {
		expect(
			decodePoyoPricingFeed(withRates({ deep: { kind: "tiered", a: nested(3) } })),
		).toBeDefined();
		expect(
			decodePoyoPricingFeed(
				withRates({ free: { kind: "per-call", base: "0", max: "999999999999.999999" } }),
			),
		).toBeDefined();
	});

	test.each([
		{ kind: "per-second", values: ["1"] },
		{ kind: "per-second", value: 1 },
		{ kind: "per-second", value: null },
		{ kind: "per-second", value: true },
		{ kind: "Per-Second", value: "1" },
		{ kind: "-second", value: "1" },
		{ kind: 1, value: "1" },
		{ value: "1" },
		{ kind: "per-second", value: "01" },
		{ kind: "per-second", value: "1.0000001" },
		{ kind: "per-second", value: "1234567890123" },
		{ kind: "per-second", "bad key": "1" },
		{ kind: "per-second", a: nested(4) },
		["per-second"],
		"per-second",
	])("rejects malformed unfamiliar rate %#", (rate) => {
		expect(decodePoyoPricingFeed(withRates({ "h3-max": rate }))).toBeUndefined();
	});

	test.each([
		{ kind: "unavailable", credits: "1" },
		{ kind: "per-request", credits: "0" },
		{ kind: "per-request", credits: "2", extra: "1" },
		{ kind: "per-image-with-references", resolutions: { "1K": "1" }, perReference: "1" },
	])("rejects a malformed familiar kind at any key %#", (rate) => {
		expect(decodePoyoPricingFeed(withRates({ "other-model": rate }))).toBeUndefined();
	});

	test.each([
		{ confirmedAt: undefined },
		{ confirmedAt: "2026-11-22T13:30:00.500Z" },
		{ confirmedAt: "2026-11-22T14:30:00+01:00" },
		{ confirmedAt: "2026-11-19T13:42:29Z" },
		{ confirmedAt: "2026-02-30T00:00:00Z" },
		{ version: 1 },
		{ provider: "toapis" },
		{ revision: "abc" },
		{ sourceDate: "2026-11-19" },
		{ extra: true },
	])("rejects invalid identity or confirmation %#", (change) => {
		const candidate: Record<string, unknown> = { ...poyoFeed, ...change };
		if ("confirmedAt" in change && change.confirmedAt === undefined) delete candidate.confirmedAt;
		expect(decodePoyoPricingFeed(candidate)).toBeUndefined();
	});

	test("accepts a confirmation at the source date", () => {
		expect(decodePoyoPricingFeed({ ...poyoFeed, confirmedAt: poyoFeed.sourceDate })).toBeDefined();
	});

	test("bounds the number of rates and their keys", () => {
		const rate = { kind: "unavailable" };
		const many = Object.fromEntries(Array.from({ length: 998 }, (_, index) => [`m${index}`, rate]));
		expect(decodePoyoPricingFeed(withRates(many))).toBeDefined();
		expect(decodePoyoPricingFeed(withRates({ ...many, extra: rate }))).toBeUndefined();
		for (const key of ["", "-lead", "a b", "a".repeat(129), "é", "_x"]) {
			expect(decodePoyoPricingFeed(withRates({ [key]: rate }))).toBeUndefined();
		}
		expect(decodePoyoPricingFeed(withRates({ ["a".repeat(128)]: rate }))).toBeDefined();
	});

	test("an own __proto__ key is inert", () => {
		const hostile = JSON.parse(
			`{"provider":"poyo","revision":"${poyoFeed.revision}","sourceDate":"${poyoFeed.sourceDate}","confirmedAt":"${poyoFeed.confirmedAt}","rates":{"z-image":{"kind":"unavailable"},"seedream-5.5":{"kind":"unavailable"},"h3":{"kind":"x","__proto__":{"polluted":"1"}}}}`,
		);
		expect(decodePoyoPricingFeed(hostile)).toBeUndefined();
		const decoded = decodePoyoPricingFeed(poyoFeed);
		expect(Object.getPrototypeOf(decoded?.rates)).toBeNull();
		expect(decoded?.rates.constructor).toBeUndefined();
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});
});

describe("PoYo rate expiry", () => {
	test("ages a feed from its confirmation, never beyond the clock", () => {
		const confirmed = Date.parse(poyoFeed.confirmedAt);
		expect(poyoFeedExpiryMs(poyoFeed)).toBe(confirmed + 30 * day);
		expect(poyoFeedExpiryMs(poyoFeed, confirmed + day)).toBe(confirmed + 30 * day);
		// A confirmation after the local clock falls back to the source date, so the expiry
		// stays fixed while the clock catches up instead of moving with every request.
		const fromSource = Date.parse(poyoFeed.sourceDate) + 30 * day;
		expect(poyoFeedExpiryMs(poyoFeed, confirmed - day)).toBe(fromSource);
		expect(poyoFeedExpiryMs(poyoFeed, confirmed - 1)).toBe(fromSource);
	});
});

test("resolution tiers decode in their exact shape and anything else stays unquotable", () => {
	const tier = { kind: "per-request-by-resolution", resolutions: { "1K": "3.5", "480x832": "2" } };
	const perImage = { kind: "per-image-by-resolution", resolutions: { "1K": "1.8" } };
	const sameName = { kind: "per-image-by-resolution", resolutions: { "1080p": "2", "1080P": "3" } };
	const zero = { kind: "per-request-by-resolution", resolutions: { "1K": "0" } };
	const empty = { kind: "per-request-by-resolution", resolutions: {} };
	const extra = { kind: "per-request-by-resolution", resolutions: { "1K": "1" }, extra: "2" };
	const feed = decodePoyoPricingFeed(withRates({ tier, perImage, sameName, zero, empty, extra }));
	if (!feed) throw new Error("A feed with tier rates must decode.");
	expect<unknown>(feed.rates.tier).toEqual(tier);
	expect(isTierRate(feed.rates.tier)).toBe(true);
	expect(isTierRate(feed.rates.perImage)).toBe(true);
	// An older build's grammar keeps these, so this build keeps them too, without quoting them.
	expect<unknown>(feed.rates.sameName).toEqual(sameName);
	expect(isTierRate(feed.rates.sameName)).toBe(false);
	expect(isTierRate(feed.rates.zero)).toBe(false);
	expect(isTierRate(feed.rates.empty)).toBe(false);
	expect(isTierRate(feed.rates.extra)).toBe(false);
	expect(poyoTierKey("480*832")).toBe("480x832");
});

describe("price tables", () => {
	const derived = derivedFixture.rates as Readonly<Record<string, { kind: string }>>;
	const tableKeys = Object.keys(derived).filter((key) => derived[key].kind.endsWith("-table"));
	const shippedKinds = Object.keys(derived).filter(
		(key) => !tableKeys.includes(key) && !["z-image", "seedream-5.5"].includes(key),
	);

	test("the fixture holds 40 derived rates: 34 tables and 6 in shipped kinds", () => {
		expect(tableKeys).toHaveLength(34);
		expect(shippedKinds).toHaveLength(6);
	});

	test("1-, 2- and 3-level tables decode, and the 40-rate feed decodes unchanged", () => {
		const decoded = decodePoyoPricingFeed(derivedFixture);
		if (!decoded) throw new Error("The 40-rate fixture must decode.");
		expect(canonicalJson(decoded)).toBe(canonicalJson(derivedFixture));
		expect(tableKeys).toEqual(
			expect.arrayContaining(["veo3.1-fast", "pixverse-v6-max", "seedance-1.5-pro"]),
		);
		for (const key of tableKeys) {
			const rate = decoded.rates[key];
			expect([key, isPriceTableRate(rate)]).toEqual([key, true]);
			expect(["per-request-table", "per-second-table"]).toContain(rate.kind);
		}
	});

	test("four levels inside a table (depth 5) make the rate, and so the feed, undecodable", () => {
		const deep = { kind: "per-request-table", table: { a: { b: { c: { d: "1" } } } } };
		expect(decodePoyoRate(deep)).toBeUndefined();
		expect(decodeUnfamiliarRate(deep)).toBeUndefined();
		expect(decodePoyoPricingFeed(withRates({ deep }))).toBeUndefined();
	});

	test.each([
		["mixed depth", { "720p": "1", "1080p": { "5": "2" } }],
		["a zero leaf", { "720p": "0" }],
		["an empty table", {}],
		["an empty level", { "720p": {} }],
		["keys that collide under case folding", { "4k": "1", "4K": "2" }],
	])("%s stays an unfamiliar, unquotable rate", (_, table) => {
		for (const kind of ["per-request-table", "per-second-table"]) {
			const rate = { kind, table };
			const feed = decodePoyoPricingFeed(withRates({ rate }));
			if (!feed) throw new Error("An unfamiliar rate keeps the feed.");
			expect<unknown>(feed.rates.rate).toEqual(rate);
			expect(isPriceTableRate(feed.rates.rate)).toBe(false);
		}
	});

	test("an extra field beside the table stays unfamiliar", () => {
		const rate = { kind: "per-second-table", table: { "720p": "1" }, extra: "2" };
		const feed = decodePoyoPricingFeed(withRates({ rate }));
		if (!feed) throw new Error("An unfamiliar rate keeps the feed.");
		expect<unknown>(feed.rates.rate).toEqual(rate);
		expect(isPriceTableRate(feed.rates.rate)).toBe(false);
	});
});

describe("an older reader", () => {
	const derived = derivedFixture.rates as Readonly<Record<string, Record<string, unknown>>>;

	test("keeps each table rate through the unfamiliar-rate grammar, unchanged", () => {
		const tables = Object.entries(derived).filter(([, rate]) =>
			String(rate.kind).endsWith("-table"),
		);
		expect(tables).toHaveLength(34);
		for (const [key, rate] of tables)
			expect<unknown>([key, decodeUnfamiliarRate(rate)]).toEqual([key, rate]);
		// seedance-1.5-pro's three dimensions sit exactly at the four-level limit.
		expect<unknown>(decodeUnfamiliarRate(derived["seedance-1.5-pro"])).toEqual(
			derived["seedance-1.5-pro"],
		);
	});

	test("quotes the 6 shipped-kind rates from the draft options it sends, at the pinned prices", () => {
		const feed = decodePoyoPricingFeed(derivedFixture);
		if (!feed) throw new Error("The 40-rate fixture must decode.");
		const rows = Object.fromEntries(queueRows.map((row) => [row.rateKey, row]));
		const now = Date.parse(feed.confirmedAt) + 1000;
		// The pinned billing blocks at ec73207: credits per request, or the tier at zero references.
		const expected: [string, Record<string, unknown>, string][] = [
			["recraft-v4.1", { size: "1:1" }, "7"],
			["recraft-v4.1-flash", { size: "1:1" }, "1.4"],
			["recraft-v4.1-pro", { size: "1:1" }, "42"],
			["gpt-image-2.5-fixed", { resolution: "1K", size: "1:1", version: "flare" }, "1.7"],
			["gpt-image-2.5-fixed", { resolution: "4K", size: "1:1", version: "flare" }, "8"],
			["kling-4.0-image", { resolution: "2K", size: "auto" }, "13"],
			["kling-4.0-image", { resolution: "4K", size: "auto" }, "19"],
			["grok-imagine-image-quality", { aspect_ratio: "1:1", resolution: "1K" }, "8"],
			["grok-imagine-image-quality", { aspect_ratio: "1:1", resolution: "2K" }, "11"],
		];
		for (const [model, options, credits] of expected) {
			const row = rows[model];
			if (!row) throw new Error(`${model} is not a queue row.`);
			expect(["per-request", "per-image-by-resolution"]).toContain(feed.rates[model].kind);
			const basis = {
				revision: feed.revision,
				feedSha256: "0".repeat(64),
				digests: { [model]: row.basis },
			};
			const quote = estimateDerivedPrice({ poyo: feed, poyoBasis: basis }, row, options, now);
			expect([model, quote]).toMatchObject([model, { status: "known", perRequest: credits }]);
		}
	});
});

describe("G7c's maximum and reference tables", () => {
	const g7cRates = g7cFixture.rates as Readonly<Record<string, Record<string, unknown>>>;
	const added = Object.keys(g7cRates).filter((key) => g7cRateKeys.includes(key));
	const ofKind = (kind: string) => added.filter((key) => g7cRates[key].kind === kind);
	// `main`'s known kinds at e82bc071 (poyo-feed.ts:174-190): any other kind is unfamiliar there.
	const mainKinds = [
		"unavailable",
		"per-request",
		"per-image-with-references",
		"per-second-by-resolution",
		"per-request-by-resolution",
		"per-image-by-resolution",
		"per-request-table",
		"per-second-table",
	];

	test("the 29 G7c rates decode with the published feed, unchanged", () => {
		expect(added).toHaveLength(29);
		expect(Object.keys(g7cRates)).toHaveLength(78);
		const decoded = decodePoyoPricingFeed(g7cFixture);
		if (!decoded) throw new Error("The G7c fixture must decode.");
		expect(canonicalJson(decoded)).toBe(canonicalJson(g7cFixture));
		expect(ofKind("per-request-maximum-table")).toHaveLength(4);
		expect(ofKind("per-request-reference-table")).toHaveLength(4);
		for (const kind of ["per-request-maximum-table", "per-request-reference-table"]) {
			for (const key of ofKind(kind)) {
				const rate = decoded.rates[key];
				expect([key, rate.kind, isPriceTableRate(rate)]).toEqual([key, kind, true]);
			}
		}
		// Ideogram v4.6's very_low exists only in the 2K tier: a ragged table at one depth.
		for (const key of ["ideogram-v4.6", "ideogram-v4.6-edit:reference-image-edit"]) {
			const rate = decoded.rates[key];
			expect([key, rate.kind, isPriceTableRate(rate)]).toEqual([key, "per-request-table", true]);
			expect(Object.keys((g7cRates[key].table as Record<string, object>)["4K"])).not.toContain(
				"very_low",
			);
		}
	});

	const table = { "1K": { high: "10.58", low: "1.31" }, "2K": { high: "21.48", low: "3.5" } };
	test.each([
		["a zero leaf", { kind: "per-request-maximum-table", table: { "1K": "0" } }],
		["a missing table", { kind: "per-request-maximum-table" }],
		["an extra field", { kind: "per-request-maximum-table", table, extra: "1" }],
		["a per-reference charge", { kind: "per-request-maximum-table", table, perReference: "1" }],
		["folded keys", { kind: "per-request-maximum-table", table: { "4k": "1", "4K": "2" } }],
		["a zero reference charge", { kind: "per-request-reference-table", table, perReference: "0" }],
		["no reference charge", { kind: "per-request-reference-table", table }],
		[
			"an extra field",
			{ kind: "per-request-reference-table", table, perReference: "2", extra: "1" },
		],
		[
			"folded keys",
			{ kind: "per-request-reference-table", table: { a: "1", A: "2" }, perReference: "2" },
		],
		[
			"mixed depth",
			{ kind: "per-request-reference-table", table: { a: "1", b: { c: "2" } }, perReference: "2" },
		],
	])("%s stays an unfamiliar, unquotable rate", (_, rate) => {
		const feed = decodePoyoPricingFeed(withRates({ rate }));
		if (!feed) throw new Error("An unfamiliar rate keeps the feed.");
		expect<unknown>(feed.rates.rate).toEqual(rate);
		expect(isPriceTableRate(feed.rates.rate)).toBe(false);
	});

	test("a depth-5 table of either kind is refused, as by every older reader", () => {
		const deep = { a: { b: { c: { d: "1" } } } };
		for (const rate of [
			{ kind: "per-request-maximum-table", table: deep },
			{ kind: "per-request-reference-table", table: deep, perReference: "1" },
		]) {
			expect(decodePoyoRate(rate)).toBeUndefined();
			expect(decodePoyoPricingFeed(withRates({ rate }))).toBeUndefined();
		}
	});

	test("an older reader keeps both new kinds through its unfamiliar grammar", () => {
		for (const kind of ["per-request-maximum-table", "per-request-reference-table"]) {
			expect(mainKinds).not.toContain(kind);
			for (const key of ofKind(kind))
				expect<unknown>([key, decodeUnfamiliarRate(g7cRates[key])]).toEqual([key, g7cRates[key]]);
		}
	});

	test("an older reader quotes none of the seven new bare keys, and never reads a scoped one", () => {
		const feed = decodePoyoPricingFeed(g7cFixture);
		if (!feed) throw new Error("The G7c fixture must decode.");
		const bare = added.filter((key) => !key.includes(":"));
		expect(bare).toHaveLength(7);
		const now = Date.parse(feed.confirmedAt) + 1000;
		for (const rateKey of bare) {
			const row = queueRows.find((entry) => entry.rateKey === rateKey);
			if (!row) throw new Error(`${rateKey} is not a queue row.`);
			// main's rows bind no price for these keys: only the key and the row's basis.
			const older = { key: row.key, rateKey, basis: row.basis, fields: [] };
			const basis = {
				revision: feed.revision,
				feedSha256: "0".repeat(64),
				digests: { [rateKey]: row.basis },
			};
			const options = Object.fromEntries(
				row.fields.flatMap(({ wire, preselect }) =>
					preselect === undefined ? [] : [[wire, preselect]],
				),
			);
			const quote = estimateDerivedPrice({ poyo: feed, poyoBasis: basis }, older, options, now);
			expect([rateKey, quote]).toMatchObject([
				rateKey,
				{ status: "unknown", reason: "rate-unavailable" },
			]);
		}
		// main's projection (e82bc071) keys every non-text row null, so an older reader never looks
		// up `<model>:<operation>`.
		for (const row of queueRows)
			if (row.key.operation !== "text-to-image") {
				expect([row.key.model, row.rateKey]).toEqual([
					row.key.model,
					`${row.key.model}:${row.key.operation}`,
				]);
			}
	});
});
