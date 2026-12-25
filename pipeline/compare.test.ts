import { expect, test } from "bun:test";
import type { ModelSpec } from "../src/lib/core/model";
import type { Price } from "../src/lib/core/price";
import type { JsonSchema } from "../src/lib/core/schema";
import { compare } from "./compare";

const spec = (id: string): ModelSpec => ({
	provider: "demo",
	operation: "generate",
	id,
	title: id,
	output: "image",
	input: { type: "object", properties: { prompt: { type: "string" } } },
	examples: [],
	source: { url: "https://example.com", readAt: "", hash: "" },
});
const none = { passed: [], failed: [], excluded: [] };

test("marks a model that one of two listings still has", () => {
	const listings = [new Set(["a"]), new Set<string>()];
	const { models, changes } = compare([spec("a"), spec("b")], none, { listings, complete: true });
	expect(models).toEqual([{ ...spec("a"), possiblyWithdrawn: true }]);
	expect(changes.withdrawn.map(({ id }) => id)).toEqual(["b"]);
});

test("withdraws an operation that its page dropped, and a model that was excluded", () => {
	const listings = [new Set(["a", "b"]), new Set(["a"])];
	const { provider, operation, id } = spec("b");
	const excluded = [{ key: { provider, operation, id }, spec: undefined, evidence: [] }];
	const { models, changes } = compare(
		[spec("a"), spec("b")],
		{ ...none, excluded },
		{ listings, complete: true },
	);
	expect(models).toEqual([]);
	expect(changes.withdrawn.map(({ id }) => id)).toEqual(["a", "b"]);
});

test("draws no conclusion from a build that missed a page", () => {
	const { models, changes } = compare([spec("a")], none, { listings: [], complete: false });
	expect(models).toEqual([spec("a")]);
	expect(changes.withdrawn).toEqual([]);
});

test("keeps the last price and its date while the price cannot be read", () => {
	const price = (value: number, readAt: string): Price => ({
		currency: "USD",
		basis: "list",
		text: `$${value}`,
		readAt,
		rule: { kind: "number", value },
	});
	const last = { ...spec("a"), price: price(1, "2030-01-01") };
	const { provider, operation, id } = last;
	const next = (input: JsonSchema) => {
		const read = { ...spec("a"), input, price: price(2, "2030-01-02") };
		const key = { provider, operation, id };
		const passed = [{ key, spec: read, evidence: [], isPriceUnread: true as const }];
		return compare([last], { ...none, passed }, { listings: [new Set(["a"])], complete: true });
	};
	const same = next(last.input);
	expect(same.models[0]?.price).toEqual(last.price);
	expect(same.changes.changed).toEqual([]);

	// The total was worked out for other options, so only the rates are still worth showing.
	const wider = next({ type: "object", properties: { hd: { type: "boolean" } } });
	const { rule: _, ...rates } = last.price;
	expect(wider.models[0]?.price).toEqual(rates);
});

test("names a change to what a list holds", () => {
	const holding = (items?: JsonSchema): ModelSpec => ({
		...spec("a"),
		input: {
			type: "object",
			properties: { image_urls: { type: "array", ...(items && { items }) } },
		},
	});
	const { provider, operation, id } = spec("a");
	const next = holding({ type: "string" });
	const passed = [{ key: { provider, operation, id }, spec: next, evidence: [] }];
	const { changes } = compare(
		[holding()],
		{ ...none, passed },
		{ listings: [new Set(["a"])], complete: true },
	);
	expect(changes.changed.map(({ what }) => what)).toEqual([["Changed image_urls"]]);
});
