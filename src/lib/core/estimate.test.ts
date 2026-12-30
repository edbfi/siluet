import { expect, test } from "bun:test";
import { estimate, type Request, unsetForPrice } from "./estimate";
import type { JsonObject } from "./json";
import type { Price, PriceRule } from "./price";
import type { JsonSchema } from "./schema";

const schema: JsonSchema = {
	type: "object",
	properties: {
		duration: { type: "integer", minimum: -1, maximum: 10, default: 5 },
		resolution: { enum: ["720p", "1080p"], type: "string" },
		clips: { type: "array", items: { type: "string" } },
		subjects: { type: "array", items: { properties: { clip: { type: "string" } } } },
	},
};
const number = (value: number): PriceRule => ({ kind: "number", value });
const field = (name: string): PriceRule => ({ kind: "field", path: [name] });
const paths = [["clips"], ["subjects", "clip"]];

function total(rule: PriceRule, input: JsonObject, clipSeconds?: Request["clipSeconds"]) {
	const price: Price = { currency: "credits", rule, basis: "exact", text: "The rate", readAt: "" };
	const result = estimate(price, { input, schema, clipSeconds });
	return result.known ? result.amount : result.text;
}

const perSecond: PriceRule = {
	kind: "product",
	of: [
		field("duration"),
		{
			kind: "table",
			rows: [
				{ when: [{ on: field("resolution"), equals: "720p" }], price: number(1.1) },
				{ when: [{ on: field("resolution"), equals: "1080p" }], price: number(2) },
			],
		},
	],
};

test("multiplies options, with documented defaults for omitted ones", () => {
	expect(total(perSecond, { duration: 3, resolution: "720p" })).toBe(3.3);
	expect(total(perSecond, { resolution: "1080p" })).toBe(10);
});

test("gives the provider's words when anything is unknown", () => {
	expect(total(perSecond, {})).toBe("The rate");
	expect(total(perSecond, { resolution: "4k" })).toBe("The rate");
	expect(total(perSecond, { resolution: "720p", duration: 11 })).toBe("The rate");
	// Zero and below ask the provider to choose a length.
	expect(total(perSecond, { resolution: "720p", duration: -1 })).toBe("The rate");
	expect(
		estimate({ currency: "USD", basis: "list", text: "Ask", readAt: "" }, { input: {}, schema }),
	).toEqual({ known: false, text: "Ask" });
});

test("names the unset fields only when any accepted value for them gives a total", () => {
	const properties: JsonSchema["properties"] = {
		duration: { type: "integer", minimum: 3, maximum: 10 },
		resolution: { type: "string", enum: ["720p", "1080p"] },
		style: { type: "string", "x-suggestions": ["ink"] },
		automatic: { type: "integer", minimum: -1, maximum: 10 },
		open: { type: "integer" },
	};
	const unset = (rule: PriceRule, input: JsonObject, more: Partial<Request> = {}) =>
		unsetForPrice(
			{ currency: "credits", rule, basis: "exact", text: "", readAt: "" },
			{ input, schema: { type: "object", properties }, ...more },
		);
	const row = (resolution: string) => ({
		when: [{ on: field("resolution"), equals: resolution }],
		price: number(1),
	});
	expect(unset(perSecond, {})).toEqual([["duration"], ["resolution"]]);
	expect(unset(perSecond, { duration: 3 })).toEqual([["resolution"]]);
	expect(unset(perSecond, { duration: 3, resolution: "720p" })).toEqual([]);
	// The length that the user set has no price, and neither has one resolution.
	expect(unset(perSecond, { duration: 11 })).toEqual([]);
	expect(unset({ kind: "table", rows: [row("720p")] }, {})).toEqual([]);
	expect(unset({ kind: "table", rows: [row("720p"), row("1080p")] }, {})).toEqual([["resolution"]]);
	// These take values that nobody can list, or that leave the choice to the provider.
	for (const name of ["style", "automatic", "open"])
		expect(unset({ kind: "product", of: [number(2), field(name)] }, {})).toEqual([]);
	const clip: PriceRule = {
		kind: "product",
		of: [field("duration"), { kind: "quantity", name: "seconds", paths }],
	};
	expect(unset(clip, { clips: ["a"] })).toEqual([]);
	expect(unset(clip, { clips: ["a"] }, { clipSeconds: { a: 2 } })).toEqual([["duration"]]);
});

test("a value that the model refuses beside the others does not count against a price", () => {
	const price = {
		currency: "credits",
		rule: {
			kind: "table",
			rows: [{ when: [{ on: field("size"), equals: "1K" }], price: number(1) }],
		},
		basis: "exact",
		text: "",
		readAt: "",
	} satisfies Price;
	const properties: JsonSchema["properties"] = {
		size: { type: "string", enum: ["1K", "4K"] },
		fast: { type: "boolean" },
	};
	const schema: JsonSchema = {
		properties,
		not: { required: ["fast", "size"], properties: { size: { const: "4K" } } },
	};
	expect(unsetForPrice(price, { input: { fast: true }, schema })).toEqual([["size"]]);
	expect(unsetForPrice(price, { input: {}, schema })).toEqual([]);
});

test("needs exactly one matching row", () => {
	const row = { when: [{ on: field("duration"), equals: 5 }], price: number(1) };
	const unsure = { when: [{ on: field("resolution"), equals: "720p" }], price: number(2) };
	expect(total({ kind: "table", rows: [row] }, {})).toBe(1);
	expect(total({ kind: "table", rows: [row, row] }, {})).toBe("The rate");
	expect(total({ kind: "table", rows: [row, unsure] }, {})).toBe("The rate");
	expect(total({ kind: "table", rows: [] }, {})).toBe("The rate");
});

test("counts and adds up attached files", () => {
	const input: JsonObject = { clips: ["a", ""], subjects: [{ clip: "b" }, {}] };
	const seconds = { a: 2.4, b: 3.4 };
	expect(total({ kind: "quantity", name: "count", paths }, input)).toBe(2);
	expect(total({ kind: "quantity", name: "seconds", paths }, input, seconds)).toBe(5.8);
	expect(total({ kind: "quantity", name: "seconds", paths, round: "up" }, input, seconds)).toBe(7);
	expect(total({ kind: "quantity", name: "seconds", paths, round: "down" }, input, seconds)).toBe(
		5,
	);
	expect(total({ kind: "quantity", name: "seconds", paths }, input, { a: 2.4 })).toBe("The rate");
	expect(total({ kind: "quantity", name: "seconds", paths }, {})).toBe(0);
});

test("rounds up without being fooled by binary arithmetic", () => {
	const sum: PriceRule = { kind: "product", of: [number(0.1), number(3), number(10)] };
	expect(total({ kind: "ceil", of: sum }, {})).toBe(3);
});

test("allows a negative difference only as a step", () => {
	const over: PriceRule = { kind: "difference", left: number(1), right: number(4) };
	expect(total({ kind: "max", of: [number(0), over] }, {})).toBe(0);
	expect(total(over, {})).toBe("The rate");
	expect(total({ kind: "quotient", left: number(1), right: number(0) }, {})).toBe("The rate");
});

test("finds whole flags in a text, also after a long dash", () => {
	const rule: PriceRule = { kind: "flagged", paths: [["prompt"]], flags: ["turbo", "r"] };
	const isFlagged = (prompt: string) =>
		total(
			{ kind: "table", rows: [{ when: [{ on: rule, equals: true }], price: number(1) }] },
			{ prompt },
		) === 1;
	expect(["a --turbo", "a --Turbo, b", "a —turbo", "a --r 4"].map(isFlagged)).toEqual([
		true,
		true,
		true,
		true,
	]);
	expect(["a turbo", "a --turbocharged", "a --ar 16:9", "a --raw"].map(isFlagged)).toEqual([
		false,
		false,
		false,
		false,
	]);
});
