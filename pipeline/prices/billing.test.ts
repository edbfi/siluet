import { expect, test } from "bun:test";
import { estimate } from "../../src/lib/core/estimate";
import type { JsonObject } from "../../src/lib/core/json";
import type { JsonSchema } from "../../src/lib/core/schema";
import type { Corrections } from "../source";
import { readBilling } from "./billing";

const input: JsonSchema = {
	type: "object",
	properties: {
		n: { type: "integer", minimum: 1, maximum: 4, default: 1 },
		duration: { type: "integer", default: 5 },
		resolution: { type: "string", enum: ["720p", "4K"], default: "720p" },
		size: { type: "string" },
		sound: { type: "boolean" },
		video_url: { type: "string" },
	},
};
const only = (...names: string[]): JsonSchema => ({
	type: "object",
	properties: Object.fromEntries(names.map((name) => [name, input.properties?.[name] ?? {}])),
});

function read(billing: JsonObject, schema: JsonSchema, corrections: Corrections = {}) {
	const model = { id: "demo", input: schema, rawInput: schema as JsonObject };
	const { price, problem } = readBilling(billing, model, corrections, "2030-01-01");
	const total = (request: JsonObject, clipSeconds?: Record<string, number>) => {
		const result = estimate(price, { input: request, schema, clipSeconds });
		return result.known ? result.amount : undefined;
	};
	return { price, problem, total };
}

const rates = { "720p": 2, "4k": 6 };
const perSecond = {
	unit: "second",
	formula: "duration * resolution_credits[resolution]",
	resolution_credits: rates,
};

test("reads a formula with a table", () => {
	const { problem, total } = read(perSecond, only("duration", "resolution"));
	expect(problem).toBeUndefined();
	expect(total({})).toBe(10);
	// The table writes 4k where the option offers 4K.
	expect(total({ duration: 3, resolution: "4K" })).toBe(18);
});

test("reads a fixed price and its description", () => {
	const billing = { unit: "task", credits: 11, formula: "11 credits per blend task" };
	expect(read(billing, only("size")).total({})).toBe(11);
	const other = { ...billing, formula: "12 credits per blend task" };
	expect(read(other, only("size")).problem).toContain("Not understood");
});

test("gives no total for a sentence that is not understood", () => {
	const unclear: JsonObject[] = [
		{ parameters: { resolution: "Rounded up at night." } },
		{ settlement: "The final charge may differ." },
		{ formula: `${perSecond.formula}; doubled on weekends` },
		{ parameters: { resolution: "HD adds 10 credits, default is 720p" } },
	];
	for (const extra of unclear) {
		const { price, problem, total } = read(
			{ ...perSecond, ...extra },
			only("duration", "resolution"),
		);
		expect(problem).toContain("Not understood");
		expect(total({})).toBeUndefined();
		expect(price.text).toContain("720p 2, 4k 6");
	}
});

test("gives no total for a field it does not know, and shows its text", () => {
	const unknown: JsonObject[] = [
		{ notes: "HD adds 10 credits" },
		{ resolution_credits: { ...rates, night: "Twice as much" } },
		{ parameters: { resolution: { hint: "HD adds 10 credits" } } },
		{ needs_quote: true },
		// The same number as in the formula, by chance.
		{ formula: "duration * 15", resolution_credits: 0, credits_per_unit: 15, hd_credits: 15 },
		{ unit: "minute" },
		{ type: "auction" },
	];
	for (const extra of unknown) {
		const { problem, total } = read({ ...perSecond, ...extra }, only("duration", "resolution"));
		expect(problem, JSON.stringify(extra)).toBeDefined();
		expect(total({})).toBeUndefined();
	}
	const { price } = read({ ...perSecond, ...unknown[0] }, only("duration", "resolution"));
	expect(price.text).toContain("HD adds 10 credits");
	expect(read({ unit: "second", credits: 4 }, only("size")).problem).toContain('each "second"');
});

test("notices a price condition beside an option", () => {
	const schema = only("duration", "resolution");
	schema.description = "A short clip. Night renders are billed twice.";
	expect(read(perSecond, schema).problem).toContain("Night renders are billed twice");
});

test("gives no total while a rate is unused or a default differs", () => {
	const schema = only("duration", "resolution");
	expect(read({ ...perSecond, input_image_credits: 0.5 }, schema).problem).toContain(
		"does not use input_image_credits",
	);
	expect(read({ ...perSecond, input_image_credits: 0 }, schema).problem).toBeUndefined();
	expect(read({ ...perSecond, default_credits: 12 }, schema).problem).toContain("default price");
	const parameters = { duration: "Defaults to 6." };
	expect(read({ ...perSecond, parameters }, schema).problem).toContain("disagree on the default");
});

test("a speed flag in the prompt leaves the price open unless the request states the speed", () => {
	const schema = (description: string): JsonSchema => ({
		type: "object",
		properties: {
			prompt: { type: "string", description },
			speed: { type: "string", enum: ["fast", "turbo"], default: "fast" },
		},
	});
	const billing = {
		unit: "request",
		formula: "speed_credits[speed]",
		speed_credits: { fast: 1, turbo: 2 },
	};
	expect(read(billing, schema("What to draw.")).total({})).toBe(1);
	const input = schema("Accepts inline flags; explicit fields take precedence.");
	const flagged = read(billing, input);
	expect(flagged.total({ prompt: "A cat --ar 16:9" })).toBe(1);
	expect(flagged.total({ prompt: "A cat --Turbo" })).toBeUndefined();
	expect(flagged.total({ prompt: "A cat --turbo", speed: "fast" })).toBe(1);
	expect(flagged.total({ speed: "turbo" })).toBe(2);
	const reviewed = read(billing, input, review(billing, input, { unpricedFlags: ["HD"] }));
	expect(reviewed.total({ prompt: "A cat --hd", speed: "fast" })).toBeUndefined();
	expect(reviewed.total({ prompt: "A cat --turbo", speed: "fast" })).toBe(1);
});

test("limits a price that is silent about results, length, shots or clips", () => {
	const fixed = { unit: "request", credits: 4 };
	const { total } = read(fixed, only("n", "video_url"));
	expect(total({})).toBe(4);
	expect(total({ n: 2 })).toBeUndefined();
	expect(total({ video_url: "https://example.com/a" })).toBeUndefined();
	expect(read(fixed, only("duration")).problem).toContain("whether duration changes it");
	const about = { ...fixed, parameters: { duration: "Requested seconds, 3-15" } };
	expect(read(about, only("duration")).problem).toContain("whether duration changes it");

	const schema = only("duration", "resolution");
	const shot: JsonSchema = { type: "object", properties: { duration: { type: "integer" } } };
	const shots: JsonSchema = { type: "array", items: shot };
	const long = read(perSecond, { ...schema, properties: { ...schema.properties, shots } });
	expect(long.total({})).toBe(10);
	expect(long.total({ shots: [{ duration: 9 }, { duration: 9 }] })).toBeUndefined();
});

/** The reviewed reading of a price, with the fingerprint that the build reports for it. */
function review(billing: JsonObject, schema: JsonSchema, more: JsonObject = {}) {
	const corrections = (print: string): Corrections => ({
		prices: [{ models: { demo: print }, note: "", ...more }],
	});
	const print = /\[(\w+)\]$/.exec(read(billing, schema, corrections("")).problem ?? "")?.[1];
	return corrections(print ?? "");
}

test("uses a reviewed reading only while the text stays the same", () => {
	const billing = { formula: "billed_seconds * rate; see notes", rate: 3 };
	const schema = only("duration", "video_url");
	const corrections = review(billing, schema, {
		terms: { billed_seconds: "duration + ceil(seconds(video_url))" },
		basis: "maximum",
	});
	const reviewed = read(billing, schema, corrections);
	expect(reviewed.problem).toBeUndefined();
	expect(reviewed.price.basis).toBe("maximum");
	expect(reviewed.total({ duration: 2, video_url: "a" }, { a: 2.2 })).toBe(15);
	expect(reviewed.total({ duration: 2, video_url: "a" })).toBeUndefined();

	const changed = read(
		{ ...billing, formula: "billed_seconds * rate; see new notes" },
		schema,
		corrections,
	);
	expect(changed.problem).toContain("changed since it was reviewed");
	expect(changed.price).toMatchObject({ basis: "exact" });
	expect(changed.price.rule).toBeUndefined();

	const wider = only("duration", "video_url", "n");
	expect(read(billing, wider, corrections).problem).toContain("changed since it was reviewed");
});

test("a reviewed reading that misses the documented default leaves only the words", () => {
	const schema = only("duration");
	const billing = { formula: "billed_seconds * rate", rate: 3, default_credits: 14 };
	const corrections = review(billing, schema, {
		terms: { billed_seconds: "duration" },
		basis: "maximum",
	});
	const { price, problem } = read(billing, schema, corrections);
	expect(problem).toContain("default price");
	expect(price.basis).toBe("exact");
	expect(price.rule).toBeUndefined();
});

test("a review ends with a new rate or a new value of an option, not with a new amount", () => {
	const schema = only("duration", "resolution");
	const billing = { ...perSecond, formula: "length * resolution_credits[tier]" };
	const corrections = review(billing, schema, {
		terms: { length: "duration", tier: "resolution" },
	});
	const isReviewed = (next: JsonObject, input = schema) =>
		read(next, input, corrections).problem === undefined;
	expect(isReviewed(billing)).toBe(true);
	expect(isReviewed({ ...billing, resolution_credits: { ...rates, "4k": 7 } })).toBe(true);
	expect(isReviewed({ ...billing, resolution_credits: { ...rates, "8k": 20 } })).toBe(false);
	expect(isReviewed({ ...billing, unit: "request" })).toBe(false);
	const resolution: JsonSchema = { type: "string", enum: ["720p", "4K", "8K"], default: "720p" };
	const wider = { ...schema, properties: { ...schema.properties, resolution } };
	expect(isReviewed(billing, wider)).toBe(false);
});

test("a review holds while a text only repeats another amount of the same rate", () => {
	const schema = only("n");
	const billing = (rate: number, text = `n * ${rate}`): JsonObject => ({
		...{ type: "dynamic", unit: "image", formula: text, display: `${rate} credits per image` },
		credits_per_unit: rate,
	});
	const reviewed = (print: string): Corrections => ({
		prices: [{ models: { demo: print }, note: "Checked", formula: "n * credits_per_unit" }],
	});
	const print = /now (\w+)\./.exec(read(billing(5), schema, reviewed("")).problem ?? "")?.[1] ?? "";
	expect(read(billing(5), schema, reviewed(print)).total({ n: 2 })).toBe(10);
	expect(read(billing(4.2), schema, reviewed(print)).total({ n: 2 })).toBe(8.4);
	// The last ones repeat an amount as a limit, and beside the name of its rate.
	for (const text of ["n * 6", "n * 5 + 1", "min(n, 5) * 5", "5 * n * credits_per_unit"])
		expect(read(billing(5, text), schema, reviewed(print)).problem).toContain("changed since");
});

test("follows new amounts only when a formula repeats the rates of its own table", () => {
	const schema = only("resolution");
	const billing = (rate: number, stated = rate) => ({
		resolution_credits: { "720p": rate, "4k": 6 },
		formula: `resolution_credits[resolution] (720p=${stated}, 4k=6)`,
	});
	const rule = { formula: "resolution_credits[resolution]" };
	const corrections = review(billing(2), schema, rule);
	const priced = (data: JsonObject) => read(data, schema, corrections);
	expect(priced(billing(2)).total({})).toBe(2);
	expect(priced(billing(3.5)).total({})).toBe(3.5);
	for (const data of [billing(3, 2), billing(2, 3), billing(2, 6)])
		expect(priced(data).problem).toContain("changed since");

	const partial = (rate: number) => ({
		...billing(rate),
		formula: `resolution_credits[resolution] (720p=${rate})`,
	});
	const incomplete = review(partial(2), schema, rule);
	expect(read(partial(3), schema, incomplete).problem).toContain("changed since");
});

test("a review ends when a number changes that is no rate, or whose rate the text names", () => {
	const schema = only("duration");
	const billing = (length: number, text: string): JsonObject => ({
		...{ unit: "second", formula: text, display: `at least ${length} credits` },
		parameters: { default_duration: length, credits_per_second: 10 },
	});
	const print = (value: JsonObject) => /\[(\w+)\]/.exec(read(value, schema).problem ?? "")?.[1];
	const formula = "duration * credits_per_second";
	expect(print(billing(5, formula))).toBeDefined();
	expect(print(billing(8, formula))).not.toBe(print(billing(5, formula)));
	const doubled = (rate: number) => ({
		...billing(5, `${rate} * ${formula}`),
		parameters: { credits_per_second: rate },
	});
	expect(print(doubled(20))).not.toBe(print(doubled(10)));
});
