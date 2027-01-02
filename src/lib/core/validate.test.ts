import { expect, test } from "bun:test";
import type { Json } from "./json";
import { isSafePattern } from "./pattern";
import type { JsonSchema } from "./schema";
import { validate } from "./validate";

const messages = (schema: JsonSchema, value: Json) =>
	validate(schema, value).map(({ path, message }) => [path.join("."), message].join(": "));

const request: JsonSchema = {
	type: "object",
	required: ["prompt"],
	additionalProperties: false,
	properties: {
		prompt: { type: "string", minLength: 1, maxLength: 5 },
		count: { type: "integer", minimum: 1, maximum: 4 },
		size: { enum: ["1:1", "16:9"] },
		images: { type: "array", maxItems: 1, items: { type: "string", format: "uri" } },
	},
};

test("accepts a request that fits", () => {
	const value = { prompt: "héllo", count: 4, size: "16:9", images: ["https://example.com/a"] };
	expect(messages(request, value)).toEqual([]);
});

test("names the place and the reason of every mistake", () => {
	const value = { count: 1.5, size: "2:1", images: ["https://example.com/a", "b"], extra: true };
	expect(messages(request, value)).toEqual([
		"prompt: is required",
		"count: must be a whole number",
		"size: must be 1:1 or 16:9",
		"images: must have at most 1 entry",
		"images.1: must be a full address, such as https://example.com/file",
		"extra: is not an option of this model",
	]);
	expect(messages(request, { prompt: "too long" })).toEqual([
		"prompt: must have at most 5 characters",
	]);
	expect(messages(request, "text")).toEqual([": must be a group of options"]);
});

test("counts characters, not UTF-16 units", () => {
	expect(messages({ maxLength: 1 }, "😀")).toEqual([]);
});

test("does not take inherited names for options", () => {
	expect(messages(request, { prompt: "a", constructor: "b" })).toEqual([
		"constructor: is not an option of this model",
	]);
	expect(messages({ required: ["toString"] }, {})).toEqual(["toString: is required"]);
});

test("checks conditions between options", () => {
	const schema: JsonSchema = {
		not: { required: ["frame", "references"] },
		if: { required: ["video"] },
		// biome-ignore lint/suspicious/noThenProperty: JSON Schema names it so.
		then: { required: ["prompt"] },
		else: { anyOf: [{ required: ["frame"] }, { required: ["references"] }] },
	};
	expect(messages(schema, { frame: "a" })).toEqual([]);
	expect(messages(schema, { video: "a" })).toEqual(["prompt: is required"]);
	expect(messages(schema, { frame: "a", references: [] })).toEqual([
		": must not include `frame` and `references` together",
	]);
	expect(validate(schema, {})).toEqual([
		{ path: ["frame"], message: "is required", missing: [["frame"], ["references"]] },
	]);
});

test("asks for one of several unset options, and names each once", () => {
	const list = { maxItems: 0 };
	expect(validate({ not: { properties: { a: list, b: list } } }, {})).toEqual([
		{ path: ["a"], message: "is required", missing: [["a"], ["b"]] },
	]);
	const forms = [{ required: ["a"] }, { required: ["a"], properties: { b: { const: 1 } } }];
	expect(validate({ anyOf: forms }, {})[0]?.missing).toEqual([["a"]]);
});

test("reports the nearest form of a choice between forms", () => {
	const schema: JsonSchema = {
		oneOf: [
			{ enum: ["1K"] },
			{ type: "object", required: ["width"], properties: { width: { type: "integer" } } },
		],
	};
	expect(messages(schema, { width: "a" })).toEqual(["width: must be a whole number"]);
	expect(messages({ oneOf: [{ type: "integer" }, { type: "number" }] }, 1)).toEqual([
		": matches several forms where only one may apply",
	]);
});

test("counts the entries of one kind", () => {
	const video: JsonSchema = { required: ["video"] };
	expect(messages({ contains: video }, [{}])).toEqual([": is missing a required kind of entry"]);
	expect(messages({ contains: video, minContains: 0, maxContains: 1 }, [])).toEqual([]);
	expect(messages({ contains: video, maxContains: 1 }, [{ video: 1 }, { video: 2 }])).toEqual([
		": has more than 1 entries of one kind",
	]);
});

test("accepts decimal steps despite binary rounding", () => {
	expect(messages({ multipleOf: 0.1 }, 0.3)).toEqual([]);
	expect(messages({ multipleOf: 0.1 }, 0.35)).toEqual([": must be a multiple of 0.1"]);
});

test("runs only patterns that finish quickly", () => {
	for (const pattern of [
		"\\S",
		"^https?://\\S+$",
		"^(?:auto|1:1|\\s*\\d+\\s*[xX]\\s*\\d+\\s*)$",
		"^(https?://\\S+|data:image/[A-Za-z0-9.+-]+;base64,\\S+)$",
		"^[a-z]{2,8}$",
		"^\\d{4}-?\\d{2}$",
	])
		expect([pattern, isSafePattern(pattern)]).toEqual([pattern, true]);
	for (const pattern of [
		"(a+)+$",
		"(a|a)*b",
		"(?:a{1,}){2,}",
		"\\s*\\s*x",
		"^(a+|b)(a+|c)$",
		`^${"a{0,99}".repeat(12)}b$`,
		"a?a?b",
		"^一*一*一*b$",
		"\\u4e00*\\u4e00*b",
		"(?=a)b",
		"(a)\\1",
		"(",
		"a".repeat(301),
	])
		expect([pattern, isSafePattern(pattern)]).toEqual([pattern, false]);
});

test("checks a text only when the pattern and the text fit the limits", () => {
	const digits = { pattern: "^\\d+$" };
	expect(messages(digits, "123")).toEqual([]);
	expect(messages(digits, "x".repeat(2_000))).toEqual([": does not have the expected format"]);
	expect(messages(digits, "x".repeat(2_001))).toEqual([]);
	expect(messages({ pattern: "(" }, "x")).toEqual([]);
	expect(messages({ pattern: "(a+)+$" }, `${"a".repeat(60)}b`)).toEqual([]);
});
