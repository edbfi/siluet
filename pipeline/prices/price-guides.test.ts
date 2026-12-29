import { expect, test } from "bun:test";
import { estimate } from "../../src/lib/core/estimate";
import type { JsonObject } from "../../src/lib/core/json";
import type { ModelSpec } from "../../src/lib/core/model";
import type { Price } from "../../src/lib/core/price";
import type { JsonSchema } from "../../src/lib/core/schema";
import { FinalError } from "../get";
import type { Corrections } from "../source";
import { priceGuides } from "./price-guides";

const input: JsonSchema = { type: "object", properties: { duration: { type: "integer" } } };

const total = (price: Price | undefined, request: JsonObject) => {
	const result = price && estimate(price, { input: request, schema: input });
	return result?.known ? result.amount : undefined;
};

const addresses = {
	list: "https://example.com/list",
	guides: "https://example.com/guide/",
	field: "tables",
};
/** A guide page as the site's framework writes it. A leading dollar sign is written twice. */
function page(tables: JsonObject) {
	const text = JSON.stringify({ intro: "a } in a text", tables, after: [1] });
	const push = (part: string) => `<script>self.__next_f.push([1,${JSON.stringify(part)}])</script>`;
	return `<html>${push(`5:${text.slice(0, 40)}`)}${push(`${text.slice(40)}\n`)}</html>`;
}
const quote = {
	charge_type: "per_second",
	unit_price: 0.1,
	estimated_price: 0.4,
	estimated_price_type: "normal",
	display_price: "$$0.4000",
};
const params = { duration: "4s" };
const table: JsonObject = {
	currency: "USD",
	sales_region: "global",
	param_schema: { duration: { affects: ["pricing"], default: "4s" } },
	rows: [{ key: "duration=4s", params, quote }],
};
const spec = (id: string): ModelSpec => ({
	provider: "demo",
	operation: "video.generate",
	id,
	title: id,
	output: "video",
	input,
	examples: [],
	source: { url: "", readAt: "", hash: "" },
});

async function read(
	files: Record<string, string | Error>,
	ids: string[],
	corrections: Corrections = {},
	isFree = false,
) {
	const asked: string[] = [];
	const get = async (url: string) => {
		asked.push(url);
		const file = files[url] ?? new FinalError("HTTP 404", 404);
		if (file instanceof Error) throw file;
		return file;
	};
	const context = { provider: "demo", operations: {}, corrections, get, readAt: "2030-01-01" };
	const prices = await priceGuides(addresses)(context, ids.map(spec));
	const notes = [...prices.notes];
	const models = ids.map((id) => {
		const draft = { key: spec(id), spec: spec(id), evidence: [], priceData: { isFree } };
		const { state, price, notes: own = [], isNotFree } = prices.priceOf(spec(id), draft);
		notes.push(...own);
		return { state, total: total(price, { duration: 8 }), price, isNotFree };
	});
	return { asked, models, urgent: notes.filter(({ urgent }) => urgent).map(({ text }) => text) };
}
const list = (...entries: JsonObject[]) => JSON.stringify({ data: entries });

test("reads one page for each model or family, and knows no price without a page", async () => {
	const family = page({ "demo-1.5": table, sister: table, unpriced: null });
	const { asked, models, urgent } = await read(
		{
			[addresses.list]: list({ model_name: "alone", default_quote: { params, quote } }),
			[`${addresses.guides}demo-1-5`]: family,
		},
		["Demo-1.5", "sister", "alone"],
	);
	expect(asked).toEqual([
		addresses.list,
		`${addresses.guides}demo-1-5`,
		`${addresses.guides}alone`,
	]);
	expect(models.map(({ total }) => total)).toEqual([0.8, 0.8, undefined]);
	expect(models[2]?.price).toBeUndefined();
	expect(models.every(({ state }) => state === "read")).toBe(true);
	expect(urgent).toEqual([]);
});

test("believes the page of a model more than a later one that also names it", async () => {
	const other = {
		...table,
		rows: [{ key: "duration=4s", params, quote: { ...quote, unit_price: 9 } }],
	};
	const { models } = await read(
		{
			[addresses.list]: list({ model_name: "other" }),
			[`${addresses.guides}one`]: page({ one: table }),
			[`${addresses.guides}two`]: page({ two: table, one: other }),
		},
		["one", "two"],
	);
	expect(models.map(({ total }) => total)).toEqual([0.8, 0.8]);
});

test("believes that a model has no price only when its page and the list agree", async () => {
	const files = {
		[addresses.list]: list({ model_name: "Listed" }),
		[`${addresses.guides}one`]: page({ one: null, two: null }),
		[`${addresses.guides}two`]: page({ two: table }),
		[`${addresses.guides}listed`]: page({ listed: null, two: null }),
	};
	const ids = ["one", "two", "listed"];
	const { models } = await read(files, ids);
	expect(models.map(({ state }) => state)).toEqual(["none", "read", "read"]);
	expect(models[1]?.total).toBe(0.8);

	const state = async (changed: Record<string, string | Error>, more: string[] = []) =>
		(await read({ ...files, ...changed }, [...ids, ...more])).models[0]?.state;
	// A list that lost its entries or their names proves nothing.
	expect(await state({ [addresses.list]: list() })).toBe("unread");
	expect(await state({ [addresses.list]: list({ model: "listed" }) })).toBe("unread");
	const partly = await read({ ...files, [addresses.list]: list({ model_name: "x" }, {}) }, ids);
	expect(partly.models.map(({ state }) => state)).toEqual(["unread", "read", "unread"]);
	expect(partly.models[1]?.total).toBe(0.8);
	expect(partly.urgent).toEqual(["Some entries of the price list have no name."]);
	// The page that failed could have been the one with the price.
	for (const answer of [new FinalError("HTTP 403", 403), "", page([] as unknown as JsonObject)])
		expect(await state({ [`${addresses.guides}family`]: answer }, ["family"])).toBe("unread");
});

test("goes on after a page that fails, and says which prices are not current", async () => {
	const { models, urgent } = await read(
		{
			[addresses.list]: list({ model_name: "other" }),
			[`${addresses.guides}one`]: new FinalError("HTTP 403", 403),
			[`${addresses.guides}two`]: page({ two: table }),
		},
		["one", "two"],
	);
	expect(models.map(({ state }) => state)).toEqual(["unread", "read"]);
	expect(urgent).toEqual(["HTTP 403"]);
});

test("an operation is free only while its page says so", async () => {
	const words = "This does not charge again.";
	const files = { [addresses.list]: list({ model_name: "other" }) };
	const corrections = { free: { "video.generate": words } };
	const free = await read(files, ["one"], corrections, true);
	expect(free.models[0]).toMatchObject({ total: 0, price: { basis: "exact", text: words } });
	const paid = await read(files, ["one"], corrections, false);
	expect(paid.models[0]).toMatchObject({ price: undefined, isNotFree: true });
	expect(paid.urgent).toEqual([`Its page does not say "${words}"`]);
});

test("a page that cannot be read or a list that fails leaves the others alone", async () => {
	const { models, urgent } = await read(
		{
			[addresses.list]: list({ model_name: "other" }),
			[`${addresses.guides}one`]: "<html>Another layout</html>",
			[`${addresses.guides}two`]: page({ two: table }),
		},
		["one", "two"],
	);
	expect(models.map(({ state, total }) => [state, total])).toEqual([
		["unread", undefined],
		["read", 0.8],
	]);
	expect(urgent).toEqual(["The page has no price table, or several."]);
	const offline = await read({ [`${addresses.guides}one`]: page({ one: table }) }, ["one"]);
	// A new model may have no other price.
	expect(offline.models[0]).toMatchObject({ state: "unread", total: 0.8 });
});

test("gives no total when the list quotes another price for the same settings", async () => {
	const { models, urgent } = await read(
		{
			[addresses.list]: list({
				model_name: "demo",
				default_quote: { params, quote: { ...quote, unit_price: 0.2, estimated_price: 0.8 } },
			}),
			[`${addresses.guides}demo`]: page({ demo: table }),
		},
		["demo"],
	);
	expect(models[0]?.total).toBeUndefined();
	expect(models[0]?.price?.text).toContain("$0.1 per second");
	expect(urgent).toEqual(["Its page and the price list state different prices."]);
});
