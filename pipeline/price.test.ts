import { expect, test } from "bun:test";
import { type ModelSpec, modelKey } from "../src/lib/core/model";
import type { Price } from "../src/lib/core/price";
import type { JsonSchema } from "../src/lib/core/schema";
import { applyPrices } from "./price";
import type { Priced } from "./source";

const spec = (id: string, changes: Partial<ModelSpec> = {}): ModelSpec => ({
	provider: "demo",
	operation: "generate",
	id,
	title: id,
	output: "image",
	input: { type: "object", properties: { prompt: { type: "string" } } },
	examples: [],
	source: { url: "https://example.com", readAt: "", hash: "" },
	...changes,
});
const price = (value: number, day = "01"): Price => ({
	currency: "USD",
	basis: "list",
	text: `$${value}`,
	readAt: `2030-01-${day}T00:00:00.000Z`,
	rule: { kind: "number", value },
});
const apply = (models: ModelSpec[], previous: ModelSpec[], priced: Priced, isRead = true) =>
	applyPrices(
		models,
		previous,
		{ notes: [], priceOf: () => ({ ...priced }) },
		new Map(
			isRead ? models.map((spec) => [modelKey(spec), { key: spec, spec, evidence: [] }]) : [],
		),
	);

test("takes the new price, also for a model that was kept", () => {
	const last = spec("a", { price: price(1) });
	const { models, notes } = apply([last], [last], { state: "read", price: price(2, "02") });
	expect(models[0]?.price).toEqual(price(2, "02"));
	expect(notes).toEqual([]);
});

test("keeps the last price and its date while the price cannot be fully read", () => {
	const last = spec("a", { price: price(1) });
	const next = (input: JsonSchema) =>
		apply([spec("a", { input })], [last], { state: "unread", price: price(2, "02") }).models[0];
	expect(next(last.input)?.price).toEqual(price(1));
	// The total was worked out for other options, so only the rates are still worth showing.
	const { rule: _, ...rates } = price(1);
	expect(next({ type: "object", properties: { hd: { type: "boolean" } } })?.price).toEqual(rates);
	const first = apply([spec("a")], [], { state: "unread", price: price(2, "02") });
	expect(first.models[0]?.price).toEqual(price(2, "02"));
});

test("a price that breaks or that the app could not read counts as unread", () => {
	const last = spec("a", { price: price(1) });
	const infinite = apply([spec("a")], [last], {
		state: "read",
		price: price(Number.POSITIVE_INFINITY, "02"),
	});
	expect(infinite.models[0]?.price).toEqual(price(1));
	const text = "Its price has an unexpected shape.";
	expect(infinite.notes).toEqual([{ about: "price", subject: "a", text, urgent: true }]);

	const priceOf = () => {
		throw new Error("Odd table");
	};
	const broken = applyPrices([spec("a")], [last], { notes: [], priceOf }, new Map());
	expect(broken.models[0]?.price).toEqual(price(1));
	expect(broken.notes).toMatchObject([{ text: "Odd table", urgent: true }]);
});

test("keeps a price that the provider stops publishing, and says so", () => {
	const last = spec("a", { price: price(1) });
	const { models, notes } = apply([spec("a")], [last], { state: "read" });
	expect(models[0]?.price).toEqual(price(1));
	const text = "Its price disappeared, so the one of 2030-01-01 stays.";
	expect(notes).toEqual([{ about: "price", subject: "generate a", text, urgent: true }]);
	// Nobody has to act when the provider itself says that there is no price.
	const gone = apply([spec("a")], [last], { state: "none" });
	expect(gone.models[0]).not.toHaveProperty("price");
	expect(gone.notes).toEqual([
		{ about: "price", subject: "generate a", text: "The provider no longer gives it a price." },
	]);
	// A model that never had one is no news.
	for (const state of ["read", "none"] as const)
		expect(apply([spec("a")], [spec("a")], { state }).notes).toEqual([]);
});

test("does not believe that many prices end at once", () => {
	const next = (count: number, ids = count) => {
		const models = Array.from({ length: count }, (_, at) =>
			spec(`m${at % ids}`, { operation: `act${at}`, price: price(1) }),
		);
		return apply(models, models, { state: "none" });
	};
	expect(next(5).models.some(({ price }) => price)).toBe(false);
	// One model with many operations has one price page.
	expect(next(6, 1).models.some(({ price }) => price)).toBe(false);
	const many = next(6);
	expect(many.models.every(({ price }) => price)).toBe(true);
	expect(many.notes.filter(({ urgent }) => urgent)).toHaveLength(6);
});

test("asks for a look when a total is lost, but not when there was none", () => {
	const { rule: _, ...rates } = price(2, "02");
	const notes = [{ about: "price" as const, subject: "a", text: "Not understood." }];
	const priced: Priced = { state: "read", price: rates, notes };
	const lost = apply([spec("a")], [spec("a", { price: price(1) })], priced);
	expect(lost.models[0]?.price).toEqual(rates);
	expect(lost.notes).toMatchObject([{ text: "Not understood.", urgent: true }]);
	expect(apply([spec("a")], [spec("a", { price: rates })], priced).notes).toEqual(notes);
	// The last total stays, so it is not lost.
	const kept = apply([spec("a")], [spec("a", { price: price(1) })], { ...priced, state: "unread" });
	expect(kept.notes).toEqual(notes);
});

test("a model that is no longer free loses its zero, but not a price that it had since", () => {
	const next = (last: number, priced: Partial<Priced> = {}) =>
		apply([spec("a")], [spec("a", { price: price(last) })], {
			...{ state: "unread", isNotFree: true },
			...priced,
		}).models[0]?.price?.text;
	expect(next(0)).toBeUndefined();
	expect(next(0, { price: price(2, "02") })).toBe("$2");
	expect(next(1)).toBe("$1");
});

test("gives no new total to a model whose page could not be read", () => {
	const { rule: _, ...rates } = price(1);
	const priced: Priced = { state: "read", price: price(2, "02") };
	const next = (last: Price, isRead: boolean) => {
		const model = spec("a", { price: last });
		return apply([model], [model], priced, isRead).models[0]?.price;
	};
	expect(next(rates, false)).toMatchObject({ text: "$2" });
	expect(next(rates, false)?.rule).toBeUndefined();
	expect(next(rates, true)).toEqual(price(2, "02"));
	expect(next(price(1), false)).toEqual(price(2, "02"));
});
