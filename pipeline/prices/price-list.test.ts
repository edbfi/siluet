import { expect, test } from "bun:test";
import { estimate } from "../../src/lib/core/estimate";
import type { JsonObject } from "../../src/lib/core/json";
import type { Price } from "../../src/lib/core/price";
import type { JsonSchema } from "../../src/lib/core/schema";
import { accountPrice, examplePrice, readPriceList } from "./price-list";

const input: JsonSchema = {
	type: "object",
	properties: {
		n: { type: "integer", default: 1 },
		duration: { type: "integer", default: 0 },
		image_urls: { type: "array", items: { type: "string" } },
		video_url: { type: "string" },
		task: { type: "string" },
		metadata: {
			type: "object",
			properties: { resolution: { type: "string", "x-suggestions": ["1k", "2k"], default: "1k" } },
		},
	},
};
const clip = "https://example.com/a";

const total = (price: Price | undefined, request: JsonObject) => {
	const result = price && estimate(price, { input: request, schema: input });
	return result?.known ? result.amount : undefined;
};

// Built from the documented reply of the account price list.
const row = (unit_price: string, conditions: JsonObject, more: JsonObject = {}): JsonObject => ({
	charge_type: "per_image",
	unit: "image",
	unit_price,
	price_basis: "results",
	group: "default",
	conditions,
	...more,
});

test("applies full price tables by their conditions", () => {
	const price = accountPrice(
		[
			row("0.05", { resolution: "1K" }),
			row("0.08", { resolution: "2K" }),
			row("0.01", {}, { group: "vip" }),
		],
		input,
		"2030-01-01",
		"global",
	);
	expect(price).toMatchObject({ basis: "list", currency: "USD" });
	expect(price?.text).toContain("region global, price group default");
	expect(total(price, {})).toBe(0.05);
	expect(total(price, { n: 3, metadata: { resolution: "2k" } })).toBe(0.24);
	expect(total(price, { metadata: { resolution: "8k" } })).toBeUndefined();
});

test("charges for images beyond the free ones, and at least the minimum", () => {
	const more = {
		input_image_unit_price: "0.01",
		free_input_image_count: 1,
		minimum_charge_usd: "0.02",
	};
	const price = accountPrice([row("0.015", {}, more)], input, "", "");
	expect(total(price, { image_urls: [clip] })).toBe(0.02);
	expect(total(price, { image_urls: [clip, clip, clip] })).toBe(0.035);
});

test("prices by the second only for a chosen length without clips", () => {
	const more = {
		charge_type: "per_second",
		unit: "second",
		price_basis: "output_seconds",
		input_unit_price: "0.1",
	};
	const price = accountPrice([row("0.2", {}, more)], input, "", "");
	expect(total(price, { duration: 4 })).toBe(0.8);
	expect(total(price, {})).toBeUndefined();
	expect(total(price, { duration: 4, video_url: clip })).toBeUndefined();
});

test("gives no total for a condition, unit or surcharge it does not know", () => {
	expect(total(accountPrice([row("0.05", { mood: "calm" })], input, "", ""), {})).toBeUndefined();
	const unclear: JsonObject[] = [
		{ unit: "1m_tokens" },
		{ pricing_period: "peak" },
		{ unit_price: "soon" },
	];
	for (const more of unclear) {
		const price = accountPrice([row("0.05", {}), row("0.05", {}, more)], input, "", "");
		expect(price?.rule).toBeUndefined();
	}
	expect(accountPrice([row("0.05", {}, { group: "vip" })], input, "", "")).toBeUndefined();
});

const example: JsonObject = {
	model_name: "demo",
	region: "global",
	param_schema: {
		duration: { type: "enum", affects: ["pricing"], default: "4s" },
		task: { type: "enum", affects: ["pricing"], default: null },
		aspect: { type: "enum", affects: ["routing"], default: "1:1" },
	},
	default_quote: {
		params: { duration: "4s" },
		quote: { charge_type: "per_second", estimated_price: 0.4, display_price: "$0.4000" },
	},
};

test("uses an example price only for exactly its own options", () => {
	const price = examplePrice(example, input, "");
	expect(price?.text).toBe(
		"List price for region global, price group default: $0.4000 with duration 4s",
	);
	expect(total(price, { duration: 4 })).toBe(0.4);
	const others: JsonObject[] = [
		{},
		{ duration: 5 },
		{ duration: 4, n: 2 },
		{ duration: 4, task: "upscale" },
		{ duration: 4, video_url: clip },
	];
	for (const request of others) expect(total(price, request)).toBeUndefined();
});

test("takes no total from an example that leaves something open", () => {
	const quote = { charge_type: "per_second", estimated_price: 0.1, display_price: "$0.1000" };
	const open: JsonObject[] = [
		{ addons: [{ key: "search" }] },
		{ param_schema: null },
		{ default_quote: { params: {}, quote } },
		{
			default_quote: { params: { duration: "4s" }, quote: { ...quote, charge_type: "per_token" } },
		},
	];
	for (const changes of open)
		expect(examplePrice({ ...example, ...changes }, input, "")?.rule).toBeUndefined();
});

test("works without either list, and asks for the full one only with a token", async () => {
	const asked: [string, string?][] = [];
	const get = async (url: string, options?: { token?: string }) => {
		asked.push([url, options?.token]);
		throw new Error("offline");
	};
	const addresses = { account: "https://example.com/full", public: "https://example.com/open" };
	const { notes } = await readPriceList(addresses, get, "");
	expect(asked).toEqual([["https://example.com/open", undefined]]);
	expect(notes).toEqual([
		{ about: "price", subject: "https://example.com/open", text: "offline", urgent: true },
	]);
	await readPriceList(addresses, get, "", "secret");
	expect(asked).toContainEqual(["https://example.com/full", "secret"]);
	expect(asked.filter(([url, token]) => url.endsWith("open") && token)).toEqual([]);
});
