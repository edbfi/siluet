import { expect, test } from "bun:test";
import { bestEffortGuides, requiredGuides } from "./catalog.ts";
import { readGuide } from "./guide.ts";
import {
	bananaGuide,
	bananaNotice,
	bananaRates,
	flightScripts,
	type GuidePage,
	gptImage25Flare,
	grokImage20,
	guidePage,
	quoteFlight,
	referenceToggleHtml,
	seedance25,
	seedream40,
	seedream50Pro,
	seedream55,
	taskModeSelector,
} from "./guide-pages.ts";

const [seedreamSpec, seedanceSpec] = requiredGuides;
const guideSpec = (model: string) => {
	const spec = bestEffortGuides.find((guide) => guide.model === model);
	if (!spec) throw new Error(`No guide for ${model}.`);
	return spec;
};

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

const seedreamRates = readGuide(guidePage(seedream55), seedreamSpec);
const perImage = (change: (quote: Record<string, unknown>) => Record<string, unknown>) =>
	record((value) => ({
		...value,
		rows: rows(value).map((row) => ({ ...row, quote: change(quote(row)) })),
	}));

test("reads the same Seedream 5.5 rates billed per request, as before 2026-12-09", () => {
	expect(readGuide(guidePage({ ...seedream55, charge: "per_request" }), seedreamSpec)).toEqual(
		seedreamRates,
	);
});

test("reads a per-image rate whose one result rate names no conditions", () => {
	const page = perImage((value) => ({
		...value,
		result_rates: { default: { conditions: {}, unit_price: value.unit_price } },
	}));
	expect(readGuide(guidePage(page), seedreamSpec)).toEqual(seedreamRates);
});

test.each([
	["a per-image rate shown per request", { ...seedream55, shownUnit: "req" }],
	[
		"a per-request rate shown per image",
		{ ...seedream55, charge: "per_request", shownUnit: "image" },
	],
] as const)("rejects %s", (_reason, page) => {
	expect(() => readGuide(guidePage(page), seedreamSpec)).toThrow("visible price in another form");
});

test.each([
	["more than one result", perImage((value) => ({ ...value, max_results: 2 }))],
	[
		"Standard's reservation on Seedream",
		perImage((value) => ({
			...value,
			max_results: 30,
			estimated_price_type: "maximum_reservation",
		})),
	],
	["no result limit", perImage(({ max_results: _, ...value }) => value)],
	["another price basis", perImage((value) => ({ ...value, price_basis: "requests" }))],
	["another unit", perImage((value) => ({ ...value, unit: "layer" }))],
	["no result rates", perImage(({ result_rates: _, ...value }) => value)],
	[
		"a second result rate",
		perImage((value) => ({
			...value,
			result_rates: {
				...(value.result_rates as object),
				layer: { conditions: { resolution: "2K" }, unit_price: 0.028 },
			},
		})),
	],
	[
		"a result rate under another name",
		perImage((value) => ({
			...value,
			result_rates: { layer: (value.result_rates as Record<string, unknown>).default },
		})),
	],
	[
		"a result rate other than the rate",
		perImage((value) => ({
			...value,
			result_rates: { default: { conditions: {}, unit_price: 0.07 } },
		})),
	],
	[
		"a result rate for another tier",
		perImage((value) => ({
			...value,
			result_rates: { default: { conditions: { resolution: "4K" }, unit_price: value.unit_price } },
		})),
	],
	[
		"a result rate on an unbilled parameter",
		perImage((value) => ({
			...value,
			result_rates: { default: { conditions: { quality: "low" }, unit_price: value.unit_price } },
		})),
	],
	[
		"another field in its result rate",
		perImage((value) => ({
			...value,
			result_rates: { default: { conditions: {}, unit_price: value.unit_price, min_results: 2 } },
		})),
	],
	[
		"result rate conditions in a list",
		perImage((value) => ({
			...value,
			result_rates: { default: { conditions: [], unit_price: value.unit_price } },
		})),
	],
] as const)("rejects a per-image rate with %s", (_reason, page) => {
	expect(() => readGuide(guidePage(page as GuidePage), seedreamSpec)).toThrow("charge type");
});

test("reads per-image base rates while No reference images is selected, as on 2026-12-09", () => {
	const page = { ...seedream55, referenceToggle: { none: true, with: false } };
	expect(readGuide(guidePage(page), seedreamSpec)).toEqual(seedreamRates);
});

test.each([
	["With reference images selected", { none: false, with: true }],
	["no Reference images toggle", false],
	["both reference states selected", { none: true, with: true }],
	["no reference state selected", { none: false, with: false }],
	[
		"a second Reference images toggle",
		[
			{ none: true, with: false },
			{ none: true, with: false },
		],
	],
] as const)("rejects a per-image table with %s", (_reason, referenceToggle) => {
	const page = { ...seedream55, referenceToggle };
	expect(() => readGuide(guidePage(page), seedreamSpec)).toThrow("without reference images");
});

test("rejects a per-image table whose No reference images toggle is outside its pricing card", () => {
	const page: GuidePage = {
		...seedream55,
		referenceToggle: false,
		tail: referenceToggleHtml({ none: true, with: false }),
	};
	expect(() => readGuide(guidePage(page), seedreamSpec)).toThrow("without reference images");
});

test("reads the toggle in the pricing card, not another elsewhere on the page", () => {
	const page = { ...seedream55, tail: referenceToggleHtml({ none: false, with: true }) };
	expect(readGuide(guidePage(page), seedreamSpec)).toEqual(seedreamRates);
});

/** Rows priced for one reference, stated on each row or once under the table. */
const withOneReference = (page: GuidePage, onEachRow: boolean): GuidePage => ({
	...page,
	capabilities: undefined,
	status: onEachRow ? undefined : "Includes 1 reference image. Base generation fee only.",
	tiers: page.tiers.map(({ quote: _, ...row }) => ({
		...row,
		params: { ...row.params, input_image_count: 1 },
		...(onEachRow && { note: "Includes 1 reference image." }),
	})),
});

test.each([
	[
		"per-image rows that each include a reference",
		withOneReference(seedream55, true),
		seedreamSpec,
	],
	[
		"per-image rows under a note that they include a reference",
		withOneReference(seedream55, false),
		seedreamSpec,
	],
	[
		"per-request rows that each include a reference",
		{ ...withOneReference(grokImage20, true), referenceToggle: { none: true, with: false } },
		guideSpec(grokImage20.model),
	],
] as const)("rejects %s while No reference images is selected", (_reason, page, spec) => {
	expect(() => readGuide(guidePage(page), spec)).toThrow("a reference priced");
});

test("reads a per-request table under a Reference images toggle only while No is selected", () => {
	const shownWith = (none: boolean) => ({ ...grokImage20, referenceToggle: { none, with: !none } });
	const spec = guideSpec(grokImage20.model);
	expect(readGuide(guidePage(shownWith(true)), spec)).toEqual(
		readGuide(guidePage(grokImage20), spec),
	);
	expect(() => readGuide(guidePage(shownWith(false)), spec)).toThrow("without reference images");
});

test.each([
	["image", "image"],
	["image batch", "image batch"],
	["request", "req"],
])("rejects a per-image Quoting… row shown per %s, even with a Common Cost Example", (_, unit) => {
	const page: GuidePage = {
		...seedream55,
		shownUnit: unit,
		tiers: seedream55.tiers.map((row) => ({ ...row, shown: "Quoting…" })),
		costs: seedream55.tiers.map(({ label, unitPrice }): [string, string] => [
			`${label} · 1 image`,
			`$${unitPrice}`,
		]),
	};
	expect(() => readGuide(guidePage(page), seedreamSpec)).toThrow("visible price in another form");
});

test("rejects Seedance rates under the wrong video input heading", () => {
	const page = tier(seedance25, 4, { group: "Without video input" });
	expect(() => readGuide(guidePage(page), seedanceSpec)).toThrow("video input");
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

test.each([
	[
		"a guide at another slug whose rates include one reference",
		gptImage25Flare,
		{
			rates: [
				{ tier: { resolution: "1K" }, usd: "0.0225" },
				{ tier: { resolution: "2K" }, usd: "0.03" },
				{ tier: { resolution: "4K" }, usd: "0.0375" },
			],
			references: { covered: 1 },
		},
	],
	[
		"unrounded rates behind Quoting… from Common Cost Examples",
		seedream50Pro,
		{
			rates: [
				{ tier: { resolution: "1k" }, usd: "0.042857" },
				{ tier: { resolution: "2k" }, usd: "0.085714" },
			],
			references: { covered: 1 },
		},
	],
	[
		"quality tiers with a charge per reference",
		grokImage20,
		{
			rates: [
				{ tier: { quality: "low", resolution: "1k" }, usd: "0.032" },
				{ tier: { quality: "medium", resolution: "1k" }, usd: "0.048" },
			],
			references: { covered: 0, usdEach: "0.008" },
		},
	],
	[
		"one Default rate with no reference pricing",
		seedream40,
		{ rates: [{ tier: {}, usd: "0.0285" }], references: { covered: 0 } },
	],
] as const)("reads %s", (_reason, page, expected) => {
	expect(readGuide(guidePage(page), guideSpec(page.model))).toEqual(expected);
});

test.each([
	[
		"a Quoting… row whose Common Cost Example differs",
		{ ...seedream50Pro, costs: [["1K · 1 text-to-image", "$0.0428"], seedream50Pro.costs?.[1]] },
	],
	[
		"two Common Cost Examples for the same quoted tier",
		{
			...seedream50Pro,
			costs: [["1K · 1 text-to-image", "$0.01"], ...(seedream50Pro.costs ?? [])],
		},
	],
	["an unbounded visible price", tier(seedream40, 0, { shown: "$1234567890123" })],
	["a Quoting… row without a Common Cost Example", { ...seedream50Pro, costs: [] }],
	["a Quoting… row whose display price differs", tier(seedream50Pro, 0, { display: "0.0430" })],
	[
		"a reference count on some rows only",
		tier(gptImage25Flare, 1, { params: { resolution: "2K" }, note: undefined }),
	],
	[
		"rows priced for one reference without the visible note",
		tier(gptImage25Flare, 0, { note: undefined }),
	],
	[
		"rows priced for one reference with no note on the rows or under the table",
		{ ...seedream50Pro, status: "Quoting…" },
	],
	[
		"a reference note on rows not priced for one",
		tier(seedream40, 0, { note: "Includes 1 reference image." }),
	],
	[
		"rows priced for one reference with a charge per reference",
		tier(gptImage25Flare, 0, { quote: { input_image_unit_price: 0.002857 } }),
	],
	["a per-request guide billed by tokens", { ...grokImage20, unit: "1M total tokens" }],
])("rejects %s", (_reason, page) => {
	expect(() => readGuide(guidePage(page as GuidePage), guideSpec(page.model))).toThrow("changed");
});

const standardSpec = guideSpec(bananaGuide.model);
const bananaRecord = (change: (record: Record<string, unknown>) => unknown): GuidePage => ({
	...bananaGuide,
	record: (value) => change(bananaGuide.record(value)),
});
const bananaRow = (index: number, patch: Record<string, unknown>) =>
	bananaRecord((value) => ({
		...value,
		rows: rows(value).map((row, at) => (at === index ? { ...row, ...patch } : row)),
	}));
const bananaQuote = (change: Record<string, unknown>) =>
	tier(bananaGuide, 2, { quote: { ...bananaGuide.tiers[2].quote, ...change } });

test("the ordinary table selects the Standard rows even when other modes share their rates", () => {
	const scrambled = bananaRecord((value) => ({ ...value, rows: rows(value).reverse() }));
	expect(readGuide(guidePage({ ...scrambled, chunks: 7 }), standardSpec)).toEqual({
		rates: bananaRates.map(([resolution, usd]) => ({ tier: { resolution }, usd: String(usd) })),
		references: { covered: 14 },
	});
});

test("an explicit zero reference surcharge agrees with the Standard terms", () => {
	const guide = {
		...bananaQuote({ input_image_unit_price: 0 }),
		capabilities: { reference_image: { input_image_unit_price: 0 } },
	};
	expect(readGuide(guidePage(guide), standardSpec).references).toEqual({ covered: 14 });
});

const cardMarker = ' data-single-model-pricing-card=""';
const summaryTaskSelector = taskModeSelector()
	.replace("<div ", "<span ")
	.replace("</div>", "</span>");

test.each([
	["no card marker", (html: string) => html.replace(cardMarker, "")],
	[
		"only a commented card marker",
		(html: string) =>
			html
				.replace(cardMarker, "")
				.replace("</section>", `<!-- <div${cardMarker}></div> --></section>`),
	],
	[
		"a second card",
		(html: string) => html.replace("</section>", `<div${cardMarker}></div></section>`),
	],
	[
		"the selector beside the card",
		(html: string) =>
			html
				.replace(taskModeSelector(), "")
				.replace(`<div${cardMarker}>`, `${taskModeSelector()}<div${cardMarker}>`),
	],
	[
		"the table beside the card",
		(html: string) =>
			html
				.replace(cardMarker, "")
				.replace(taskModeSelector(), `<div${cardMarker}>${taskModeSelector()}</div>`),
	],
	[
		"a pricing card in closed details",
		(html: string) =>
			html
				.replace(`<div${cardMarker}>`, `<details><summary>Prices</summary><div${cardMarker}>`)
				.replace("</section>", "</details></section>"),
	],
])("gaps Standard for %s", (_, change) => {
	expect(() => readGuide(change(guidePage(bananaGuide)), standardSpec)).toThrow();
});

test.each([
	[
		"a trailing CSS comment",
		`<div${cardMarker}>`,
		`<div style="display:none/* trailing"${cardMarker}>`,
	],
	["a comment before none", `<div${cardMarker}>`, `<div style="display: /**/none"${cardMarker}>`],
	["an encoded none", `<div${cardMarker}>`, `<div style="display: n&#111;ne"${cardMarker}>`],
	[
		"a task selector in closed details without a summary",
		taskModeSelector(),
		`<details>${taskModeSelector()}</details>`,
	],
	[
		"a task selector in the second summary of closed details",
		taskModeSelector(),
		`<details><summary>Modes</summary><summary>${summaryTaskSelector}</summary></details>`,
	],
	["a closed dialog", taskModeSelector(), `<dialog>${taskModeSelector()}</dialog>`],
	[
		"an indirectly labelled reference control on the card itself",
		`<div${cardMarker}>`,
		`<div${cardMarker} role="group" aria-labelledby="refs"><span id="refs">Reference images</span><button aria-pressed="true">With reference images</button>`,
	],
	["a hidden card", `<div${cardMarker}>`, `<div hidden${cardMarker}>`],
	[
		"a hidden outer ancestor",
		'<section id="module-pricing">',
		'<section hidden id="module-pricing">',
	],
	[
		"a hidden table",
		'<table><thead><tr><th scope="col">Item / Spec',
		'<table hidden><thead><tr><th scope="col">Item / Spec',
	],
	["a hidden data row", "<tr><td>1K<span>", "<tr hidden><td>1K<span>"],
	["a hidden notice", `<span>${bananaNotice}`, `<span hidden>${bananaNotice}`],
	[
		"a hidden utility class on the notice",
		`<span>${bananaNotice}`,
		`<span class="text-xs hidden">${bananaNotice}`,
	],
	["a zero-size notice", `<span>${bananaNotice}`, `<span style="font-size:0">${bananaNotice}`],
	["a transparent notice", `<span>${bananaNotice}`, `<span style="opacity:0">${bananaNotice}`],
	["an ambiguous notice", `<span>${bananaNotice}`, `<span aria-hidden="true">${bananaNotice}`],
	["hidden credits", "4 credits / image", "<span hidden>4 credits / image</span>"],
	["credits per request", "4 credits / image", "4 credits / req"],
	["an extra visible charge", "~100 image / $10", "~100 image / $10 + $1 per reference"],
	[
		"a hidden task selector",
		'<div role="group" aria-label="Task Mode">',
		'<div hidden role="group" aria-label="Task Mode">',
	],
	[
		"an accessibility-hidden task button",
		'<button aria-pressed="true">Generate / Edit',
		'<button aria-hidden="true" aria-pressed="true">Generate / Edit',
	],
	[
		"an inline-hidden selector ancestor",
		taskModeSelector(),
		`<div style="display: none !important">${taskModeSelector()}</div>`,
	],
])("gaps Standard for %s", (_, before, after) => {
	const html = guidePage(bananaGuide);
	expect(html).toContain(before);
	expect(() => readGuide(html.replace(before, after), standardSpec)).toThrow();
});

test.each([
	[
		"the first summary of closed details",
		`<details>Other modes<summary>${summaryTaskSelector}</summary></details>`,
	],
	[
		"the body of open details",
		`<details open><summary>Modes</summary>${taskModeSelector()}</details>`,
	],
])("reads Standard with its task selector in %s", (_, selector) => {
	const html = guidePage(bananaGuide);
	expect(readGuide(html.replace(taskModeSelector(), selector), standardSpec)).toEqual(
		readGuide(html, standardSpec),
	);
});

test.each(["font-family:&quot;Inter&quot;", String.raw`font-family:In\74 er`])(
	"gaps Standard for a contradictory reference note with style %s",
	(style) => {
		const html = guidePage({
			...bananaGuide,
			tail: `<p role="status" style="${style}">Includes 1 reference image.</p>`,
		});
		expect(() => readGuide(html, standardSpec)).toThrow("included reference");
	},
);

test.each([
	'Includes <span style="font-family:&quot;Inter&quot;">1</span><span style="display:n&#111;ne"> older</span> reference image.',
	'<span style="display:n&#111;ne">Details </span>Includes 1 reference image.',
	'Includes <span style="display:n&#111;ne">older terms </span>1 reference image.',
])(
	"gaps Standard when uncertain text may obscure a contradictory reference note (%s)",
	(status) => {
		const html = guidePage({
			...bananaGuide,
			tail: `<p role="status">${status}</p>`,
		});
		expect(() => readGuide(html, standardSpec)).toThrow("included reference");
	},
);

test.each([
	'<p role="status" style="display:\u00a0none">Includes 1 reference image.</p>',
	'<dialog style="display:block"><p role="status">Includes 1 reference image.</p></dialog>',
	'<p role="status" style="display:none;display:block">Includes 1 reference image.</p>',
	'<p role="status" aria-hidden="true">Includes 1 reference image.</p>',
	'<div style="visibility:hidden"><p role="status" style="visibility:visible">Includes 1 reference image.</p></div>',
])("gaps Standard for a visually available reference note %s", (tail) => {
	expect(() => readGuide(guidePage({ ...bananaGuide, tail }), standardSpec)).toThrow(
		"included reference",
	);
});

test.each([
	'<p style="font-family:&quot;Inter&quot;">About this model</p>',
	'<dialog><p role="status">Includes 1 reference image.</p></dialog>',
	'<p role="status" style="display:none">Includes 1 reference image.</p>',
	'<p role="status" aria-hidden="true" style="display:none">Includes 1 reference image.</p>',
	'<p role="status" hidden style="display:none">Includes 1 reference image.</p>',
	'<details><summary>Older terms</summary><p role="status">Includes 1 reference image.</p></details>',
])("reads Standard with unrelated markup %s", (tail) => {
	expect(readGuide(guidePage({ ...bananaGuide, tail }), standardSpec)).toEqual(
		readGuide(guidePage(bananaGuide), standardSpec),
	);
});

test("reads Standard with uncertain styling on an unused price-table cell", () => {
	const html = guidePage(bananaGuide);
	expect(html).toContain('data-label="Official API"');
	const styled = html.replace('data-label="Official API"', 'style="font-family:&quot;Inter&quot;"');
	expect(readGuide(styled, standardSpec)).toEqual(readGuide(html, standardSpec));
});

test("the responsive table heading identifies the Standard price columns", () => {
	const html = guidePage(bananaGuide).replaceAll(
		"<thead>",
		'<thead class="hidden md:table-header-group">',
	);
	expect(readGuide(html, standardSpec).rates).toHaveLength(4);
});

test.each([
	["disabled references", { enabled: false, max_count: 0 }],
	["a narrowed reference maximum", { enabled: true, min_count: 0, max_count: 1 }],
	["a required reference", { min_count: 1 }],
	["a lower free allowance", { free_count: 13 }],
	[
		"a priced capability",
		{ key: "reference_image", unit: "image", unit_price_usd: 0.01, effective_price_usd: 0.01 },
	],
	["an unreadable capability", null],
])("gaps Standard for %s in the reference capability", (_, reference_image) => {
	const guide = { ...bananaGuide, capabilities: { reference_image } };
	expect(() => readGuide(guidePage(guide), standardSpec)).toThrow("included references");
});

test("an explicit reference capability agreeing with Standard's allowance preserves all tiers", () => {
	const guide = {
		...bananaGuide,
		capabilities: {
			reference_image: { enabled: true, min_count: 0, max_count: 14, free_count: 14 },
		},
	};
	expect(readGuide(guidePage(guide), standardSpec)).toEqual({
		rates: bananaRates.map(([resolution, usd]) => ({ tier: { resolution }, usd: String(usd) })),
		references: { covered: 14 },
	});
});

test("Seedream 5.5 continues to accept its pricing section without a card marker", () => {
	expect(readGuide(guidePage(seedream55).replace(cardMarker, ""), seedreamSpec)).toEqual(
		seedreamRates,
	);
});

const flightFragment = (json: string) => JSON.stringify(json).slice(1, -1);

test("gaps Standard when a duplicate children property discards the pricing component", () => {
	const end = '"initialModel":"gemini-nano-banana-3"}';
	const html = guidePage(bananaGuide)
		.replace("1a:{", flightFragment('1a:{"children":{'))
		.replace(flightFragment(end), flightFragment(end + String.raw`,"\u0063hildren":null}`));
	expect(() => readGuide(html, standardSpec)).toThrow("duplicate JSON properties");
});

test("reads Standard past an unrelated multibyte Flight text record containing a quote marker", () => {
	const text = 'café 🖼️\nf1:{"initialPricingRatesByModel":{}}\n';
	const record = `f0:T${Buffer.byteLength(text).toString(16)},${text}`;
	const html = guidePage({ ...bananaGuide, tail: flightScripts(record, 3) });
	expect(readGuide(html, standardSpec)).toEqual({
		rates: bananaRates.map(([resolution, usd]) => ({ tier: { resolution }, usd: String(usd) })),
		references: { covered: 14 },
	});
});

test("reads Standard with escaped property names and JSON punctuation inside a string", () => {
	const guide = bananaRecord((value) => ({ ...value, note: '}, "key": "other", {' }));
	const html = guidePage(guide)
		.replace(
			flightFragment('"initialPricingRatesByModel":'),
			flightFragment(String.raw`"\u0069nitialPricingRatesByModel" : `),
		)
		.replace(
			flightFragment('"key":"resolution=1K"'),
			flightFragment(String.raw`"\u006bey" : "resolution=1K"`),
		);
	expect(readGuide(html, standardSpec).rates).toHaveLength(4);
});

test("gaps Standard when its enclosing record repeats the decoded rate-map key", () => {
	const property = flightFragment('"initialModel":');
	const replacement = flightFragment(
		String.raw`"\u0069nitialPricingRatesByModel":{},"initialModel":`,
	);
	const html = guidePage(bananaGuide);
	expect(html).toContain(property);
	expect(() => readGuide(html.replace(property, replacement), standardSpec)).toThrow("ambiguous");
});

test.each([
	['"key":"resolution=1K"', '"key":"resolution=1K|task=layer","key":"resolution=1K"'],
	[
		'"key":"resolution=1K"',
		String.raw`"\u006bey":"resolution=1K|task=layer","key":"resolution=1K"`,
	],
	[
		'"params":{"resolution":"1K"}',
		'"params":{"resolution":"1K","task":"layer"},"params":{"resolution":"1K"}',
	],
	[
		'"params":{"resolution":"2K","task":"upscale"}',
		'"params":{"resolution":"2K","task":"layer","task":"upscale"}',
	],
	['"charge_type":"per_image"', '"charge_type":"per_request","charge_type":"per_image"'],
])("gaps Standard for duplicate properties in %s", (original, ambiguous) => {
	const html = guidePage(bananaGuide);
	expect(html).toContain(flightFragment(original));
	expect(() =>
		readGuide(html.replace(flightFragment(original), flightFragment(ambiguous)), standardSpec),
	).toThrow("duplicate JSON properties");
});

test.each([
	["missing selector", { ...bananaGuide, controls: "" }],
	["selector outside the card", { ...bananaGuide, controls: "", tail: taskModeSelector() }],
	["upscale selected", { ...bananaGuide, controls: taskModeSelector("Image Upscale") }],
	["layer selected", { ...bananaGuide, controls: taskModeSelector("Layered Images") }],
	[
		"two modes selected",
		{
			...bananaGuide,
			controls: taskModeSelector().replace('false">Image Upscale', 'true">Image Upscale'),
		},
	],
	[
		"an indirectly labelled reference group",
		{
			...bananaGuide,
			controls: `${taskModeSelector()}<span id="refs">Reference images</span><div role="group" aria-labelledby="refs"><button aria-pressed="true">With reference images</button></div>`,
		},
	],
	[
		"an extra pressed control without a labelled group",
		{
			...bananaGuide,
			controls: `${taskModeSelector()}<button aria-pressed="true">With reference images</button>`,
		},
	],
	["duplicate selector", { ...bananaGuide, controls: taskModeSelector() + taskModeSelector() }],
	[
		"two buttons with joined labels and states",
		{
			...bananaGuide,
			controls:
				'<div role="group" aria-label="Task Mode"><button aria-pressed="false">Generate / Edit=true,Image Upscale</button><button aria-pressed="false">Layered Images</button></div>',
		},
	],
	[
		"an extra task button",
		{
			...bananaGuide,
			controls: taskModeSelector().replace(
				"</div>",
				'<button aria-pressed="false">Other</button></div>',
			),
		},
	],
	[
		"conflicting reference selector",
		{ ...bananaGuide, referenceToggle: { none: true, with: false } },
	],
	[
		"conflicting reference select",
		{
			...bananaGuide,
			controls: `${taskModeSelector()}<select aria-label="Reference images"></select>`,
		},
	],
	[
		"a second task control with another role",
		{ ...bananaGuide, controls: `${taskModeSelector()}<select aria-label="Task Mode"></select>` },
	],
	["upscale key without task in its parameters", bananaRow(4, { params: { resolution: "2K" } })],
	["inconsistent resolution", bananaRow(5, { key: "resolution=2K|task=upscale" })],
	["inconsistent task value", bananaRow(4, { key: "resolution=2K|task=layer" })],
	[
		"unknown task",
		bananaRow(4, { key: "resolution=2K|task=other", params: { resolution: "2K", task: "other" } }),
	],
	[
		"ambiguous parameters",
		bananaRow(4, { params: { resolution: "2K", task: "upscale", input_image_count: 1 } }),
	],
	["duplicate ordinary tier", bananaRow(4, { key: "resolution=2K", params: { resolution: "2K" } })],
	[
		"duplicate upscale",
		bananaRecord((value) => ({ ...value, rows: [...rows(value), rows(value)[4]] })),
	],
	[
		"duplicate layer",
		bananaRecord((value) => ({ ...value, rows: [...rows(value), rows(value)[8]] })),
	],
	["missing layer", bananaRecord((value) => ({ ...value, rows: rows(value).slice(0, -1) }))],
	[
		"missing upscale",
		bananaRecord((value) => ({ ...value, rows: rows(value).filter((_, index) => index !== 4) })),
	],
	[
		"unexpected upscale tier",
		bananaRow(4, {
			key: "resolution=1K|task=upscale",
			params: { resolution: "1K", task: "upscale" },
		}),
	],
	["another default", bananaRow(4, { is_default: true })],
	[
		"conflicting default key",
		bananaRecord((value) => ({ ...value, default_row_key: "resolution=1K|task=layer" })),
	],
	[
		"missing ordinary 8K",
		bananaRecord((value) => ({ ...value, rows: rows(value).filter((_, index) => index !== 3) })),
	],
	["one missing notice", tier(bananaGuide, 0, { note: undefined })],
	["changed cap", tier(bananaGuide, 3, { note: bananaNotice.replace("30", "20") })],
	["an extra disclosure", tier(bananaGuide, 1, { note: `${bananaNotice} Extra fees.` })],
	["another visible tier", tier(bananaGuide, 2, { label: "1K" })],
	["different credits", tier(bananaGuide, 1, { credits: "4" })],
	["a request total column", { ...bananaGuide, priceColumn: "Total per request" }],
	["different embedded display", tier(bananaGuide, 3, { display: "0.07" })],
	["an Official quote", bananaQuote({ model: "gemini-nano-banana-3-official" })],
	["a regional record", bananaRecord((value) => ({ ...value, sales_region: "cn" }))],
	["a different currency", bananaRecord((value) => ({ ...value, currency: "CNY" }))],
	["different charge type alone", bananaQuote({ charge_type: "per_request" })],
	["different embedded unit", bananaQuote({ unit: "req" })],
	["different visible unit", { ...bananaGuide, shownUnit: "req" }],
	["different billing basis", bananaQuote({ price_basis: "requests" })],
	["a one-result quote", bananaQuote({ max_results: 1 })],
	["a string count", bananaQuote({ max_results: "30" })],
	["normal estimate", bananaQuote({ estimated_price_type: "normal" })],
	[
		"missing resolution condition",
		bananaQuote({ result_rates: { default: { conditions: {}, unit_price: 0.04 } } }),
	],
	[
		"conflicting resolution condition",
		bananaQuote({
			result_rates: { default: { conditions: { resolution: "8K" }, unit_price: 0.04 } },
		}),
	],
	[
		"another result rate",
		bananaQuote({
			result_rates: { default: { conditions: { resolution: "4K" }, unit_price: 0.04 }, extra: {} },
		}),
	],
	[
		"different result rate",
		bananaQuote({
			result_rates: { default: { conditions: { resolution: "4K" }, unit_price: 0.06 } },
		}),
	],
	["estimated deposit", bananaQuote({ estimated_price: 0.16 })],
	["a discounted estimate", bananaQuote({ estimated_price: 0.01 })],
	[
		"ordinary quote surcharge",
		{
			...bananaGuide,
			tiers: bananaGuide.tiers.map((row) => ({
				...row,
				quote: { ...row.quote, input_image_unit_price: 0.01 },
			})),
		},
	],
	[
		"reference capability surcharge",
		{ ...bananaGuide, capabilities: { reference_image: { input_image_unit_price: 0.01 } } },
	],
	[
		"nonrouting input count",
		bananaRecord((value) => ({
			...value,
			param_schema: {
				input_image_count: { type: "integer", default: 0, min: 0, max: 14, affects: ["pricing"] },
			},
		})),
	],
	[
		"different input count maximum",
		bananaRecord((value) => ({
			...value,
			param_schema: {
				input_image_count: { type: "integer", default: 0, min: 0, max: 10, affects: ["routing"] },
			},
		})),
	],
	[
		"changed default input count",
		bananaRecord((value) => ({
			...value,
			param_schema: {
				input_image_count: { type: "integer", default: 1, min: 0, max: 14, affects: ["routing"] },
			},
		})),
	],
	["unreadable price", tier(bananaGuide, 3, { shown: "Quoting…" })],
	["different displayed 8K price", tier(bananaGuide, 3, { shown: "$0.07" })],
	["upscale table beside ordinary controls", { ...bananaGuide, tiers: bananaGuide.tiers.slice(1) }],
	[
		"layer table beside ordinary controls",
		{
			...bananaGuide,
			tiers: bananaGuide.tiers.map((row) => ({ ...row, shown: `$${row.unitPrice * 4}` })),
		},
	],
] satisfies [string, GuidePage][])("gaps Standard for %s", (_, guide) => {
	expect(() => readGuide(guidePage(guide), standardSpec)).toThrow();
});
