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
	const { models, changes } = compare([spec("a"), spec("b")], none, { listings, unread: [] });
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
		{ listings, unread: [] },
	);
	expect(models).toEqual([]);
	expect(changes.withdrawn.map(({ id }) => id)).toEqual(["a", "b"]);
});

test("draws no conclusion from a build that missed a page", () => {
	const { models, changes } = compare([spec("a")], none, {
		listings: [],
		unread: ["https://example.com/a"],
	});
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
		return compare([last], { ...none, passed }, { listings: [new Set(["a"])], unread: [] });
	};
	const same = next(last.input);
	expect(same.models[0]?.price).toEqual(last.price);
	expect(same.changes.changed).toEqual([]);

	// The total was worked out for other options, so only the rates are still worth showing.
	const wider = next({ type: "object", properties: { hd: { type: "boolean" } } });
	const { rule: _, ...rates } = last.price;
	expect(wider.models[0]?.price).toEqual(rates);
});

test("keeps a price that the provider stops publishing, and says so", () => {
	const rule = { kind: "number", value: 1 } as const;
	const price = { currency: "USD", basis: "list", text: "$1", readAt: "2030-01-01", rule } as const;
	const { provider, operation, id } = spec("a");
	const passed = [{ key: { provider, operation, id }, spec: spec("a"), evidence: [] }];
	const rest = { listings: [new Set(["a"])], unread: [] };
	const { models, notes } = compare([{ ...spec("a"), price }], { ...none, passed }, rest);
	expect(models[0]?.price).toEqual(price);
	expect(notes).toEqual([
		{
			about: "price",
			subject: "generate a",
			text: "Its price disappeared, so the one of 2030-01-01 stays.",
			urgent: true,
		},
	]);
	// Nobody has to act when the provider itself says that there is no price.
	const gone = passed.map((draft) => ({ ...draft, hasNoPrice: true as const }));
	const next = compare([{ ...spec("a"), price }], { ...none, passed: gone }, rest);
	expect(next.models[0]?.price).toBeUndefined();
	expect(next.changes.changed.map(({ what }) => what)).toEqual([["Changed the price"]]);
	expect(next.notes).toEqual([
		{ about: "price", subject: "generate a", text: "The provider no longer gives it a price." },
	]);
	// A model that never had one is no news.
	expect(compare([spec("a")], { ...none, passed: gone }, rest).notes).toEqual([]);
	expect(compare([spec("a")], { ...none, passed }, rest).notes).toEqual([]);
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
		{ listings: [new Set(["a"])], unread: [] },
	);
	expect(changes.changed.map(({ what }) => what)).toEqual([["Changed image_urls"]]);
});

test("drops a withdrawn price with the old options, but not many prices at once", () => {
	const rule = { kind: "number", value: 1 } as const;
	const price = { currency: "USD", basis: "list", text: "$1", readAt: "2030-01-01", rule } as const;
	const next = (count: number, last: Partial<ModelSpec> = {}, ids = count) => {
		const specs = Array.from({ length: count }, (_, at) => ({
			...spec(`m${at % ids}`),
			operation: `act${at}`,
		}));
		const passed = specs.map((spec) => {
			const { provider, operation, id } = spec;
			return { key: { provider, operation, id }, spec, evidence: [], hasNoPrice: true as const };
		});
		const previous = specs.map((spec) => ({ ...spec, ...last, price }));
		return compare(previous, { ...none, passed }, { listings: [], unread: [] });
	};
	const properties = Object.fromEntries(["a", "b", "c", "d"].map((name) => [name, {}]));
	const [kept] = next(1, { input: { type: "object", properties } }).models;
	expect(Object.keys(kept?.input.properties ?? {})).toHaveLength(4);
	expect(kept?.price).toBeUndefined();

	expect(next(5).models.some(({ price }) => price)).toBe(false);
	// One model with many operations has one price page.
	expect(next(6, {}, 1).models.some(({ price }) => price)).toBe(false);
	const many = next(6);
	expect(many.models.every((model) => model.price === price)).toBe(true);
	expect(many.notes.filter(({ urgent }) => urgent)).toHaveLength(6);
});
