import { expect, test } from "bun:test";
import { estimate } from "../../src/lib/core/estimate";
import type { JsonObject } from "../../src/lib/core/json";
import type { JsonSchema } from "../../src/lib/core/schema";
import { readFormula } from "./formula";

const schema: JsonSchema = {
	type: "object",
	properties: {
		duration: { type: "integer" },
		tier: { type: "string", enum: ["low", "high"] },
		size: { type: "string" },
		sound: { type: "boolean" },
		images: { type: "array", items: { type: "string" } },
	},
};
const rates = {
	rate: 2,
	by_length: { 5: 10, 8: 14 },
	by_sound: { true: 3, false: 1 },
	nested: { low: { true: 7, false: 5 }, high: 9 },
};

function calculate(source: string, input: JsonObject, terms: Record<string, string> = {}) {
	const names = { schema, rates, terms, choices: { size: ["wide", "tall"] }, defaults: {} };
	const { rule } = readFormula(source, names);
	const price = { currency: "credits", basis: "exact", text: "", readAt: "", rule } as const;
	const result = estimate(price, { input, schema });
	return result.known ? result.amount : "unknown";
}

test("follows the usual order of arithmetic", () => {
	expect(calculate("2 + 3 * 4 - 6 / (1 + 2)", {})).toBe(12);
	expect(calculate("max(0, rate - 5) + min(4, rate) + ceil(7 / 2)", {})).toBe(6);
});

test("looks up prices by number, switch and several options", () => {
	expect(calculate("by_length[duration]", { duration: 8 })).toBe(14);
	expect(calculate("by_length[duration]", { duration: 6 })).toBe("unknown");
	expect(calculate("by_sound[sound]", { sound: false })).toBe(1);
	expect(calculate("nested[tier][sound]", { tier: "low", sound: true })).toBe(7);
	// One price for the whole tier, whatever the sound.
	expect(calculate("nested[tier][sound]", { tier: "high" })).toBe(9);
});

test("chooses by an option, and knows no price for a value it was not told about", () => {
	const source = "size == 'wide' ? 1 : tier == 'low' ? 2 : 3";
	expect(calculate(source, { size: "wide", tier: "low" })).toBe(1);
	expect(calculate(source, { size: "tall", tier: "high" })).toBe(3);
	expect(calculate(source, { size: "640x480", tier: "high" })).toBe("unknown");
	expect(calculate("present(images) ? unknown : rate", { images: ["a"] })).toBe("unknown");
	expect(calculate("present(images) ? unknown : rate", {})).toBe(2);
});

test("explains names with terms, which may refine an option", () => {
	const terms = { duration: "present(duration) ? duration : 5", key: "sound ? 'true' : 'false'" };
	expect(calculate("duration * by_sound[key]", { sound: true }, terms)).toBe(15);
	expect(calculate("rate * len(images)", { images: ["a", "b"] })).toBe(4);
});

test("refuses everything else", () => {
	for (const source of [
		"process.exit(1)",
		"mystery * 2",
		"rate; 3",
		"rate ** 2",
		"rates",
		"nested[tier]",
		"by_length[duration + 1]",
		"tier == duration ? 1 : 2",
		"len(nothing)",
		"(rate",
		"rate rate",
		"",
	])
		expect(() => calculate(source, {}), source).toThrow();
});
