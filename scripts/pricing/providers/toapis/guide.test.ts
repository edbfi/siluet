import { expect, test } from "bun:test";
import { requiredGuides } from "./catalog.ts";
import { readGuide } from "./guide.ts";
import {
	flightScripts,
	type GuidePage,
	guidePage,
	quoteFlight,
	seedance25,
	seedream55,
} from "./guide-pages.ts";

const [seedreamSpec, seedanceSpec] = requiredGuides;

test("reads Seedream 5.5's tiers and reference rate from the page's quote data", () => {
	expect(readGuide(guidePage(seedream55), seedreamSpec)).toEqual({
		rates: [
			{ tier: { resolution: "1K" }, usd: "0.016" },
			{ tier: { resolution: "1.5K" }, usd: "0.016" },
			{ tier: { resolution: "2K" }, usd: "0.028" },
			{ tier: { resolution: "3K" }, usd: "0.0632" },
		],
		references: { covered: 0, usdEach: "0.0064" },
	});
});

test("reads Seedance 2.5's token rates by video input and resolution, never across them", () => {
	expect(readGuide(guidePage(seedance25), seedanceSpec)).toEqual({
		rates: [
			{ tier: { has_video_input: "false", resolution: "480p" }, usd: "10" },
			{ tier: { has_video_input: "false", resolution: "720p" }, usd: "10" },
			{ tier: { has_video_input: "false", resolution: "1080p" }, usd: "11" },
			{ tier: { has_video_input: "false", resolution: "4k" }, usd: "4.7" },
			{ tier: { has_video_input: "true", resolution: "480p" }, usd: "6" },
			{ tier: { has_video_input: "true", resolution: "720p" }, usd: "6" },
			{ tier: { has_video_input: "true", resolution: "1080p" }, usd: "6.571429" },
			{ tier: { has_video_input: "true", resolution: "4k" }, usd: "2.9" },
		],
	});
});

test("reads quote data split across flight chunks", () => {
	expect(readGuide(guidePage({ ...seedream55, chunks: 7 }), seedreamSpec).rates).toHaveLength(4);
});

const tier = (page: GuidePage, index: number, change: Partial<GuidePage["tiers"][number]>) => ({
	...page,
	tiers: page.tiers.map((row, at) => (at === index ? { ...row, ...change } : row)),
});
const record = (change: (record: Record<string, unknown>) => unknown) => ({
	...seedream55,
	record: change,
});
const rows = (record: Record<string, unknown>) => record.rows as Record<string, unknown>[];
const quote = (row: Record<string, unknown>) => row.quote as Record<string, unknown>;

test.each([
	[
		"another canonical URL",
		{ ...seedream55, canonical: "https://toapis.com/model-guide/x" },
		"canonical",
	],
	["another title", { ...seedream55, title: "Seedream 5.0" }, "title"],
	["a visible row the data does not round to", tier(seedream55, 2, { shown: "$0.029" }), "visible"],
	[
		"a display price the data does not round to",
		tier(seedream55, 2, { display: "0.0290" }),
		"display",
	],
	[
		"a visible row without data",
		record((value) => ({ ...value, rows: rows(value).slice(0, 3) })),
		"visible",
	],
	[
		"a data row without a visible row",
		record((value) => ({
			...value,
			rows: [...rows(value), { ...rows(value)[3], params: { resolution: "4K" } }],
		})),
		"visible",
	],
	["a visible label for another tier", tier(seedream55, 1, { label: "1.25K" }), "label"],
	[
		"two rows for one tier",
		tier(seedream55, 1, { label: "1K", params: { resolution: "1k" } }),
		"twice",
	],
	[
		"an unexpected billed parameter",
		tier(seedream55, 0, { params: { resolution: "1K", quality: "low" } }),
		"parameters",
	],
	["a regional record", record((value) => ({ ...value, sales_region: "cn" })), "global"],
	["another currency", record((value) => ({ ...value, currency: "CNY" })), "USD"],
	["another model's record", { ...seedream55, model: "doubao-seedream-5-0", others: {} }, "data"],
	[
		"token billing on a per-request page",
		record((value) => ({
			...value,
			rows: rows(value).map((row) => ({
				...row,
				quote: { ...quote(row), charge_type: "per_token" },
			})),
		})),
		"charge",
	],
	[
		"an estimate above the base rate",
		tier(seedream55, 0, { quote: { input_image_unit_price: 0.0064, estimated_price: 0.0224 } }),
		"estimate",
	],
	[
		"a rate beyond six decimal places",
		tier(seedream55, 0, { unitPrice: 0.0160001, display: "0.0160" }),
		"rate",
	],
	["a zero rate", tier(seedream55, 0, { unitPrice: 0, shown: "$0", display: "0.0000" }), "rate"],
	[
		"a reference rate that differs by row",
		tier(seedream55, 3, { quote: { input_image_unit_price: 0.007 } }),
		"reference",
	],
	[
		"a reference rate missing from the capabilities",
		{ ...seedream55, capabilities: {} },
		"reference",
	],
	[
		"a fractional free reference allowance",
		{
			...seedream55,
			capabilities: { reference_image: { free_count: 0.5, input_image_unit_price: 0.0064 } },
		},
		"reference",
	],
	["no quote data", { ...seedream55, flight: flightScripts('0:["$","div",null,{}]\n') }, "data"],
	[
		"a second copy of the quote data",
		{ ...seedream55, tail: "<script>window.initialPricingRatesByModel={}</script>" },
		"data",
	],
	[
		"unreadable quote data",
		{
			...seedream55,
			flight: flightScripts(
				'1a:{"initialPricingRatesByModel":{"doubao-seedream-5-5":{"rows":[}}\n',
			),
		},
		"Unreadable",
	],
	[
		"an unreadable flight string",
		{ ...seedream55, tail: '<script>self.__next_f.push([1,"\\x"])</script>' },
		"Unreadable",
	],
	["a missing price table", { ...seedream55, tiers: [] }, "table"],
] as const)("rejects %s", (_reason, page, message) => {
	expect(() => readGuide(guidePage(page as GuidePage), seedreamSpec)).toThrow(message);
});

test("reads a free reference allowance as references the base rate covers", () => {
	const page = {
		...seedream55,
		capabilities: { reference_image: { free_count: 1, input_image_unit_price: 0.0064 } },
	};
	expect(readGuide(guidePage(page), seedreamSpec).references).toEqual({
		covered: 1,
		usdEach: "0.0064",
	});
});

test("rejects a Seedance page whose rates depend on another duration", () => {
	const page = tier(seedance25, 3, {
		params: { duration: "15", has_video_input: false, resolution: "4k" },
	});
	expect(() => readGuide(guidePage(page), seedanceSpec)).toThrow("parameters");
});

test("rejects a Seedance page with the per-request charge of another model", () => {
	expect(() => readGuide(guidePage({ ...seedance25, unit: "req" }), seedanceSpec)).toThrow();
});

test("reads only the named model when the quote data names another model too", () => {
	const flight = flightScripts(
		quoteFlight({ "seedance-2.5-ext": { model: "seedance-2.5-ext", rows: [] } }),
	);
	expect(() => readGuide(guidePage({ ...seedance25, flight }), seedanceSpec)).toThrow("data");
});
