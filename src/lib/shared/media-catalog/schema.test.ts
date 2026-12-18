import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import catalog from "../../../../scripts/media-catalog/sources/poyo-0460d4a.json";
import openapi from "../../../../scripts/media-catalog/sources/poyo-openapi-2026-12-18.json";
import { reviewedRules } from "../../server/providers/poyo/catalog/rules";
import { canonicalJson } from "./canonical";
import {
	allowedPatterns,
	boundRules,
	constructs,
	effectiveDefault,
	type ReviewedRule,
	type RowSchemas,
	type Schema,
	uncovered,
	validateBody,
	validateInput,
} from "./schema";

const sha = (schema: unknown) => createHash("sha256").update(canonicalJson(schema)).digest("hex");
function row(id: string): RowSchemas {
	const entry = catalog.entries.find((item) => item.model_id === id);
	if (!entry) throw new Error(`No catalog entry for ${id}.`);
	const api = (openapi.models as Record<string, { input: string }>)[id];
	const apiSchema = api && (openapi.schemas as Record<string, Schema>)[api.input];
	return {
		catalog: { schema: entry.input_schema as Schema, sha256: sha(entry.input_schema) },
		rest: apiSchema ? { schema: apiSchema, sha256: api.input } : null,
	};
}
const isBody = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object";
const object = (properties: Schema, extra: Schema = {}): Schema => ({
	type: "object",
	properties,
	...extra,
});

describe("supported constructs", () => {
	const cases: [string, Schema, unknown[], unknown[]][] = [
		["type string", object({ a: { type: "string" } }), ["x"], [1]],
		["type integer", object({ a: { type: "integer" } }), [3], [3.5, "3"]],
		["type number", object({ a: { type: "number" } }), [3.5], ["3.5"]],
		["type boolean", object({ a: { type: "boolean" } }), [false], [0]],
		["enum", object({ a: { type: "string", enum: ["x", "y"] } }), ["y"], ["z"]],
		[
			"minimum and maximum",
			object({ a: { type: "integer", minimum: 2, maximum: 4 } }),
			[2, 4],
			[1, 5],
		],
		// maxLength counts code points: one emoji is one.
		[
			"minLength and maxLength",
			object({ a: { type: "string", minLength: 2, maxLength: 3 } }),
			["ab", "😀😀😀"],
			["a", "abcd"],
		],
		[
			"array items, minItems and maxItems",
			object({
				a: { type: "array", minItems: 1, maxItems: 2, items: { type: "string", format: "uri" } },
			}),
			[["https://a.example/x"]],
			[
				[],
				["https://a.example/x", "https://b.example/y", "https://c.example/z"],
				["not a uri"],
				[1],
			],
		],
	];
	test.each(cases)("%s passes and refuses", (_name, schema, good, bad) => {
		expect(constructs(schema)).toEqual([]);
		for (const value of good) expect(validateInput(schema, { a: value })).toEqual([]);
		for (const value of bad) expect(validateInput(schema, { a: value })).not.toEqual([]);
	});

	test("required and additionalProperties", () => {
		const schema = object(
			{ a: { type: "string" } },
			{ required: ["a"], additionalProperties: false },
		);
		expect(validateInput(schema, { a: "x" })).toEqual([]);
		expect(validateInput(schema, {})).toEqual(["input needs a"]);
		expect(validateInput(schema, { a: "x", b: 1 })).toEqual(["input does not accept b"]);
		expect(validateInput({ ...schema, additionalProperties: true }, { a: "x", b: 1 })).toEqual([]);
	});

	test("default is never added before validating", () => {
		const schema = object(
			{ a: { type: "string", enum: ["x"], default: "x" } },
			{ required: ["a"] },
		);
		expect(validateInput(schema, {})).toEqual(["input needs a"]);
	});

	test("allOf, not, if/then/else and anyOf over required lists", () => {
		const schema = object(
			{ a: { type: "string" }, b: { type: "string" }, c: { type: "integer" } },
			{
				allOf: [
					{ not: { required: ["a", "b"] } },
					{
						if: { required: ["a"] },
						// biome-ignore lint/suspicious/noThenProperty: `then` is the JSON Schema keyword under test.
						then: { properties: { c: { maximum: 5 } } },
						else: { required: ["c"] },
					},
				],
				anyOf: [{ required: ["a"] }, { properties: { c: { minimum: 1 } }, required: ["c"] }],
			},
		);
		expect(constructs(schema)).toEqual([]);
		expect(validateInput(schema, { a: "x", c: 5 })).toEqual([]);
		expect(validateInput(schema, { c: 2 })).toEqual([]);
		expect(validateInput(schema, { a: "x", b: "y" })).not.toEqual([]);
		expect(validateInput(schema, { a: "x", c: 6 })).not.toEqual([]);
		expect(validateInput(schema, {})).not.toEqual([]);
		expect(validateInput(schema, { c: 0 })).not.toEqual([]);
	});
});

describe("patterns", () => {
	const values: Record<string, [string[], string[]]> = {
		"\\S": [
			["a", " a "],
			["", "   "],
		],
		"^https?://": [
			["https://x", "http://x y"],
			["ftp://x", " https://x"],
		],
		"^https?://\\S+$": [["https://x.example/a"], ["https://x y", "data:image/png;base64,AA"]],
		"^\\d+x\\d+$": [["1024x768"], ["1024 x 768", "1024X768", "4:3"]],
	};
	test("the allowlist is exactly the four reviewed patterns", () => {
		expect(Object.keys(allowedPatterns).sort()).toEqual(Object.keys(values).sort());
	});
	test.each(Object.entries(values))("%s runs on the value", (pattern, [good, bad]) => {
		const schema = object({ a: { type: "string", pattern } });
		expect(constructs(schema)).toEqual([]);
		for (const value of good) expect(validateInput(schema, { a: value })).toEqual([]);
		for (const value of bad) expect(validateInput(schema, { a: value })).not.toEqual([]);
	});
	test("any other pattern leaves its option uncovered, and the row is fine without it", () => {
		const schema = object(
			{
				prompt: { type: "string" },
				size: { type: "string", pattern: "^\\s*\\d+\\s*[xX]\\s*\\d+\\s*$" },
			},
			{ required: ["prompt"] },
		);
		expect(constructs(schema)).toEqual([
			{ field: "size", construct: 'pattern "^\\\\s*\\\\d+\\\\s*[xX]\\\\s*\\\\d+\\\\s*$"' },
		]);
		expect(validateInput(schema, { prompt: "x", size: "1024x768" })).toEqual([
			`size is not offered: pattern "^\\\\s*\\\\d+\\\\s*[xX]\\\\s*\\\\d+\\\\s*$"`,
		]);
		expect(validateInput(schema, { prompt: "x" })).toEqual([]);
	});
});

describe("constructs outside the subset", () => {
	test.each([
		["oneOf", { oneOf: [{ enum: ["a"] }, { pattern: "^\\d+x\\d+$" }] }, "oneOf"],
		["const", { type: "string", const: "a" }, "const"],
		[
			"x- keyword",
			{ type: "string", "x-video-duration-seconds": true },
			"x-video-duration-seconds",
		],
		["nested object", { type: "object", properties: {} }, "nested object"],
		["untyped", { description: "anything" }, "untyped property"],
		["untyped with a bound", { maxLength: 3 }, "untyped property"],
		["untyped with a minimum", { minimum: 1 }, "untyped property"],
		["untyped with a format", { format: "uri" }, "untyped property"],
		["untyped items", { type: "array", items: { maxLength: 3 } }, "untyped property"],
		[
			"contains",
			{ type: "array", items: { type: "string" }, contains: { type: "string" } },
			"contains",
		],
	])("%s on an optional input uncovers only that option", (_name, declaration, construct) => {
		const schema = object(
			{ prompt: { type: "string" }, extra: declaration },
			{ required: ["prompt"] },
		);
		expect(constructs(schema)).toEqual([{ field: "extra", construct }]);
		expect(validateInput(schema, { prompt: "x" })).toEqual([]);
		expect(validateInput(schema, { prompt: "x", extra: "a" })).toEqual([
			`extra is not offered: ${construct}`,
		]);
	});
	test("a construct on the whole schema refuses every body", () => {
		const schema = object({ prompt: { type: "string" } }, { "x-server-validation": {} });
		expect(validateInput(schema, { prompt: "x" })).toEqual(["input uses x-server-validation"]);
		const oneOf = object({ prompt: { type: "string" } }, { oneOf: [{ required: ["prompt"] }] });
		expect(validateInput(oneOf, { prompt: "x" })).toEqual(["input uses oneOf"]);
	});
	test("an anyOf branch other than a required list is a construct", () => {
		const schema = object(
			{ a: { type: "string" } },
			{ anyOf: [{ properties: { a: { enum: ["x"] } } }] },
		);
		expect(constructs(schema).map(({ construct }) => construct)).toEqual([
			"anyOf branch without required",
		]);
	});
});

describe("combinators fail closed", () => {
	const fields = { a: { type: "string" }, b: { type: "string" } };
	test("a const inside a combinator fragment invalidates the whole schema", () => {
		const schema = object(fields, {
			// biome-ignore lint/suspicious/noThenProperty: `then` is the JSON Schema keyword under test.
			allOf: [{ if: { properties: { a: { const: "x" } } }, then: { required: ["b"] } }],
		});
		expect(constructs(schema)).toEqual([{ field: null, construct: "const", within: "allOf" }]);
		expect(validateInput(schema, { b: "y" })).toEqual(["input uses const in allOf"]);
	});
	test("a combinator-level const invalidates the whole schema", () => {
		const schema = object(fields, { allOf: [{ const: { a: "x" } }] });
		expect(constructs(schema)).toEqual([{ field: null, construct: "const", within: "allOf" }]);
		expect(validateInput(schema, { a: "x" })).toEqual(["input uses const in allOf"]);
	});
	test("a fragment type outside the declaration types invalidates the whole schema", () => {
		const schema = object(fields, { not: { properties: { a: { type: "object" } } } });
		expect(constructs(schema)).toEqual([
			{ field: null, construct: 'type "object"', within: "not" },
		]);
		expect(validateInput(schema, { a: "x" })).toEqual(['input uses type "object" in not']);
		const typed = object(fields, { not: { properties: { a: { type: "string", enum: ["x"] } } } });
		expect(constructs(typed)).toEqual([]);
	});
	test("only a schema-level rule for that exact combinator replaces it", () => {
		const schema = object(fields, {
			// biome-ignore lint/suspicious/noThenProperty: `then` is the JSON Schema keyword under test.
			allOf: [{ if: { properties: { a: { const: "x" } } }, then: { required: ["b"] } }],
		});
		const digest = sha(schema);
		const rule: ReviewedRule = {
			id: "fixture-allOf",
			model: "fixture",
			source: "catalog",
			schemaSha256: digest,
			field: null,
			constructs: ["allOf"],
			quote: "b is required when a is x",
			check: (body) => (isBody(body) && body.a === "x" && !("b" in body) ? "needs b" : null),
		};
		expect(
			validateInput(
				schema,
				{ a: "x", b: "y" },
				{ sha256: digest, source: "catalog", rules: [rule] },
			),
		).toEqual([]);
		expect(
			validateInput(schema, { a: "x" }, { sha256: digest, source: "catalog", rules: [rule] }),
		).toEqual(["input needs b"]);
		// A rule for another combinator, or a stale hash, leaves the schema refused.
		const anyOf = { ...rule, constructs: ["anyOf"] };
		expect(
			validateInput(
				schema,
				{ a: "x", b: "y" },
				{ sha256: digest, source: "catalog", rules: [anyOf] },
			),
		).toEqual(["input uses const in allOf"]);
		expect(
			validateInput(
				schema,
				{ a: "x", b: "y" },
				{ sha256: "0".repeat(64), source: "catalog", rules: [rule] },
			),
		).toEqual(["input uses const in allOf"]);
	});
});

describe("malformed keywords are constructs", () => {
	test.each([
		["enum", { type: "string", enum: "x" }],
		["minimum", { type: "integer", minimum: "1" }],
		["maximum", { type: "integer", maximum: Number.POSITIVE_INFINITY }],
		["minLength", { type: "string", minLength: 1.5 }],
		["maxLength", { type: "string", maxLength: -1 }],
		["minItems", { type: "array", items: { type: "string" }, minItems: -1 }],
		["maxItems", { type: "array", items: { type: "string" }, maxItems: "2" }],
	])("a malformed %s uncovers its option", (keyword, declaration) => {
		const schema = object(
			{ prompt: { type: "string" }, extra: declaration },
			{ required: ["prompt"] },
		);
		expect(constructs(schema)).toEqual([{ field: "extra", construct: `malformed ${keyword}` }]);
		expect(validateInput(schema, { prompt: "x", extra: "a" })).toEqual([
			`extra is not offered: malformed ${keyword}`,
		]);
	});
	test.each([
		["required that is not an array", { required: "prompt" }, "malformed required"],
		["required that names a non-string", { required: [1] }, "malformed required"],
		// biome-ignore lint/suspicious/noThenProperty: `then` is the JSON Schema keyword under test.
		["then without if", { then: { required: ["prompt"] } }, "then without if"],
		["else without if", { else: { required: ["prompt"] } }, "else without if"],
	])("%s invalidates the whole schema", (_name, extra, construct) => {
		const schema = object({ prompt: { type: "string" } }, extra);
		expect(constructs(schema)).toEqual([{ field: null, construct }]);
		expect(validateInput(schema, { prompt: "x" })).toEqual([`input uses ${construct}`]);
	});
	test("a malformed keyword inside a fragment invalidates the whole schema", () => {
		const schema = object(
			{ a: { type: "string" } },
			{ allOf: [{ properties: { a: { enum: "x" } } }, { not: { required: "a" } }] },
		);
		expect(constructs(schema)).toEqual([
			{ field: null, construct: "malformed enum", within: "allOf" },
			{ field: null, construct: "malformed required", within: "allOf" },
		]);
	});
});

describe("only own properties resolve", () => {
	test("__proto__ in a body is an undeclared field", () => {
		const schema = object({ a: { type: "string" } }, { additionalProperties: false });
		expect(validateInput(schema, JSON.parse('{"__proto__": 1}'))).toEqual([
			"input does not accept __proto__",
		]);
	});
	test("an effective default needs a source that owns the field", () => {
		expect(effectiveDefault([], "a")).toEqual({ state: "unresolved", reason: "missing" });
		const source = JSON.parse('{"type":"object","properties":{}}') as Schema;
		expect(effectiveDefault([source], "__proto__")).toEqual({
			state: "unresolved",
			reason: "one source",
		});
	});
});

describe("rules cover exact constructs", () => {
	test("a rule for oneOf does not hide another construct on the same field", () => {
		const klein = row("flux-3-klein");
		const [catalogRule] = reviewedRules.filter(
			(item) => item.model === "flux-3-klein" && item.source === "catalog",
		);
		const properties = klein.catalog.schema.properties as Record<string, Schema>;
		const extra: Schema = {
			...klein.catalog.schema,
			properties: { ...properties, size: { ...properties.size, "x-server-validation": true } },
		};
		const digest = sha(extra);
		const rule = { ...catalogRule, schemaSha256: digest };
		const bound = { sha256: digest, source: "catalog" as const, rules: [rule] };
		expect(validateInput(extra, { prompt: "A fox", size: "3:2" }, bound)).toEqual([
			"size is not offered: x-server-validation",
		]);
		expect(validateInput(extra, { prompt: "A fox" }, bound)).toEqual([]);
	});

	const oneOf = [{ enum: ["a"] }, { pattern: "^\\d+x\\d+$" }];
	const fieldRule = (schema: Schema, extra: Partial<ReviewedRule> = {}): ReviewedRule => ({
		id: "fixture-size",
		model: "fixture",
		source: "catalog",
		schemaSha256: sha(schema),
		field: "size",
		constructs: ["oneOf"],
		quote: "",
		check: () => null,
		...extra,
	});
	const bind = (schema: Schema, rule: ReviewedRule, source: "catalog" | "rest" = "catalog") => ({
		sha256: sha(schema),
		source,
		rules: [rule],
	});

	test("a rule strips only the keywords it names and keeps type and maxLength", () => {
		const schema = object({ size: { type: "string", maxLength: 3, oneOf } });
		const rule = fieldRule(schema);
		expect(uncovered(schema, bind(schema, rule))).toEqual([]);
		expect(validateInput(schema, { size: "a" }, bind(schema, rule))).toEqual([]);
		expect(validateInput(schema, { size: "abcd" }, bind(schema, rule))).toEqual([
			"size is longer than 3 characters",
		]);
		expect(validateInput(schema, { size: 7 }, bind(schema, rule))).toEqual(["size must be string"]);
	});

	test("a rule strips the keyword behind each construct it names, on the field and its items", () => {
		const slow = "(a+)+$";
		const size = object({ size: { type: "string", maxLength: 9, pattern: slow } });
		const sizeRule = fieldRule(size, { constructs: [`pattern ${JSON.stringify(slow)}`] });
		expect(uncovered(size, bind(size, sizeRule))).toEqual([]);
		expect(validateInput(size, { size: "1024x1024" }, bind(size, sizeRule))).toEqual([]);
		expect(validateInput(size, { size: "1024x10240" }, bind(size, sizeRule))).toEqual([
			"size is longer than 9 characters",
		]);
		expect(validateInput(size, { size: 7 }, bind(size, sizeRule))).toEqual(["size must be string"]);

		const urls = object({
			size: { type: "array", minItems: 1, maxItems: 2, items: { type: "string", pattern: slow } },
		});
		const urlsRule = fieldRule(urls, { constructs: [`pattern ${JSON.stringify(slow)}`] });
		expect(uncovered(urls, bind(urls, urlsRule))).toEqual([]);
		expect(validateInput(urls, { size: ["a"] }, bind(urls, urlsRule))).toEqual([]);
		expect(validateInput(urls, { size: [] }, bind(urls, urlsRule))).toEqual([
			"size has fewer than 1 items",
		]);
		expect(validateInput(urls, { size: ["a", "b", "c"] }, bind(urls, urlsRule))).toEqual([
			"size has more than 2 items",
		]);
		expect(validateInput(urls, { size: [7] }, bind(urls, urlsRule))).toEqual([
			"size[0] must be string",
		]);
		expect(validateInput(urls, { size: "a" }, bind(urls, urlsRule))).toEqual([
			"size must be array",
		]);

		const bad = object({ size: { type: "string", enum: ["a"], maxLength: -1 } });
		const badRule = fieldRule(bad, { constructs: ["malformed maxLength"] });
		expect(validateInput(bad, { size: "a" }, bind(bad, badRule))).toEqual([]);
		expect(validateInput(bad, { size: "b" }, bind(bad, badRule))).toEqual([
			"size is not an allowed value",
		]);

		// A rule that replaces a declaration the validator cannot read replaces all of it.
		const odd = object({ size: { type: "wat", maxLength: 1 } });
		const oddRule = fieldRule(odd, { constructs: ['type "wat"'], check: () => null });
		expect(validateInput(odd, { size: "abc" }, bind(odd, oddRule))).toEqual([]);
	});

	test("a rule that covers nothing on its field is refused", () => {
		const schema = object({ size: { type: "string", enum: ["a"] } });
		const rule = fieldRule(schema, { check: () => "always refused" });
		expect(boundRules(schema, bind(schema, rule))).toEqual([]);
		expect(validateInput(schema, { size: "a" }, bind(schema, rule))).toEqual([]);
		expect(validateInput(schema, { size: "b" }, bind(schema, rule))).toEqual([
			"size is not an allowed value",
		]);
		// A rule naming a construct its field lacks is refused even beside one it has.
		const both = object({ size: { type: "string", oneOf } });
		const extra = fieldRule(both, { constructs: ["oneOf", "const"] });
		expect(boundRules(both, bind(both, extra))).toEqual([]);
		expect(validateInput(both, { size: "a" }, bind(both, extra))).toEqual([
			"size is not offered: oneOf",
		]);
	});

	test("a rule with no construct binds by hash to a field the schema declares, and checks it", () => {
		const schema = object({
			image_urls: { type: "array", maxItems: 10, items: { type: "string", format: "uri" } },
			n: { type: "integer", minimum: 1, maximum: 6 },
		});
		const total = fieldRule(schema, {
			field: "image_urls",
			constructs: [],
			check: (value, body) =>
				Array.isArray(value) && value.length + Number(body.n ?? 1) > 15
					? "with n exceeds 15"
					: null,
		});
		expect(boundRules(schema, bind(schema, total))).toEqual([total]);
		const urls = (count: number) =>
			Array.from({ length: count }, (_, i) => `https://media.example/${i}.png`);
		expect(validateInput(schema, { image_urls: urls(10), n: 1 }, bind(schema, total))).toEqual([]);
		expect(validateInput(schema, { image_urls: urls(10), n: 6 }, bind(schema, total))).toEqual([
			"image_urls with n exceeds 15",
		]);
		// A changed hash, another source or an undeclared field binds nothing.
		expect(boundRules(schema, { ...bind(schema, total), sha256: "0".repeat(64) })).toEqual([]);
		expect(boundRules(schema, bind(schema, total, "rest"))).toEqual([]);
		expect(boundRules(schema, bind(schema, { ...total, field: "mask_url" }))).toEqual([]);
		// A schema-level rule with no construct checks the whole body.
		const whole = fieldRule(schema, {
			field: null,
			constructs: [],
			check: (body) => ((body as { n?: number }).n === 3 ? "refuses three" : null),
		});
		expect(validateInput(schema, { n: 3 }, bind(schema, whole))).toEqual(["input refuses three"]);
	});

	test("a rule reviewed for one source never covers the other, even with the same digest", () => {
		const schema = object({ size: { type: "string", oneOf } });
		const rest = fieldRule(schema, { source: "rest" });
		expect(uncovered(schema, bind(schema, rest, "catalog"))).toEqual([
			{ field: "size", construct: "oneOf" },
		]);
		expect(uncovered(schema, bind(schema, rest, "rest"))).toEqual([]);
		expect(
			validateBody(
				{
					catalog: { schema, sha256: sha(schema) },
					rest: { schema, sha256: sha(schema) },
				},
				{ size: "a" },
				[rest],
			),
		).toEqual(["catalog: size is not offered: oneOf"]);
	});

	test("an untyped declaration reports every malformed or disallowed value keyword", () => {
		const declaration = { oneOf, pattern: "(a+)+$", maxLength: -1, enum: "x" };
		const schema = object({ size: declaration });
		expect(constructs(schema)).toEqual([
			{ field: "size", construct: "oneOf" },
			{ field: "size", construct: 'pattern "(a+)+$"' },
			{ field: "size", construct: "malformed maxLength" },
			{ field: "size", construct: "malformed enum" },
		]);
		const rule = fieldRule(schema);
		expect(boundRules(schema, bind(schema, rule))).toEqual([rule]);
		expect(validateInput(schema, { size: "a" }, bind(schema, rule))).toEqual([
			'size is not offered: pattern "(a+)+$"',
			"size is not offered: malformed maxLength",
			"size is not offered: malformed enum",
		]);
		expect(constructs(object({ size: { items: { type: "string" } } }))).toEqual([
			{ field: "size", construct: "items without type" },
		]);
	});

	test("a schema-level rule covers only top-level combinators", () => {
		const schema = object({ a: { type: "string" } }, { "x-server-validation": {} });
		const rule = fieldRule(schema, { field: null, constructs: ["x-server-validation"] });
		expect(boundRules(schema, bind(schema, rule))).toEqual([]);
		expect(validateInput(schema, { a: "x" }, bind(schema, rule))).toEqual([
			"input uses x-server-validation",
		]);
		// Naming a supported keyword never strips it from the check.
		const typed = object({ a: { type: "string" } }, { allOf: [{ const: {} }] });
		const wide = fieldRule(typed, { field: null, constructs: ["allOf", "type"] });
		expect(boundRules(typed, bind(typed, wide))).toEqual([]);
		expect(validateInput(typed, { a: "x" }, bind(typed, wide))).toEqual([
			"input uses const in allOf",
		]);
	});
});

describe("reviewed rules", () => {
	const klein = row("flux-3-klein");
	const rule = reviewedRules.filter((item) => item.model === "flux-3-klein");
	test("the flux-3-klein rule is bound to the pinned schema and replaces its oneOf", () => {
		expect(rule.map(({ schemaSha256 }) => schemaSha256)).toEqual([
			klein.catalog.sha256,
			klein.rest?.sha256 as string,
		]);
		expect(constructs(klein.catalog.schema)).toEqual([{ field: "size", construct: "oneOf" }]);
		expect(constructs(klein.rest?.schema as Schema)).toEqual([
			{ field: "size", construct: "oneOf" },
		]);
		const [catalogRule, restRule] = rule;
		expect(
			boundRules(klein.catalog.schema, { ...klein.catalog, source: "catalog", rules: rule }),
		).toEqual([catalogRule]);
		expect(
			boundRules(klein.rest?.schema as Schema, { ...klein.rest, source: "rest", rules: rule }),
		).toEqual([restRule]);
	});
	test("a listed ratio passes, an unlisted ratio and the wrong tier are refused", () => {
		const body = (size: string, resolution?: string) => ({
			prompt: "A fox",
			size,
			...(resolution && { resolution }),
		});
		expect(validateBody(klein, body("3:2"), rule)).toEqual([]);
		expect(validateBody(klein, body("1536x1024", "2K"), rule)).toEqual([]);
		const both = (error: string) => [`catalog: size ${error}`, `API: size ${error}`];
		expect(validateBody(klein, body("21:9"), rule)).toEqual(
			both("is neither a listed ratio nor WIDTHxHEIGHT"),
		);
		expect(validateBody(klein, body("1536x1024", "1K"), rule)).toEqual(both("needs resolution 2K"));
		expect(validateBody(klein, body("1536x1024"), rule)).toEqual(both("needs resolution 2K"));
		expect(validateBody(klein, body("1530x1024", "2K"), rule)).toEqual(
			both("has a side not divisible by 16"),
		);
		expect(validateBody(klein, body("4112x1024", "4K"), rule)).toEqual(
			both("has a side outside 256-4096"),
		);
		expect(validateBody(klein, body("1536 x 1024", "2K"), rule)).not.toEqual([]);
	});
	test("explicit dimensions with a leading zero are refused", () => {
		expect(
			validateBody(klein, { prompt: "A fox", size: "01536x1024", resolution: "2K" }, rule),
		).toEqual([
			"catalog: size has a side with a leading zero",
			"API: size has a side with a leading zero",
		]);
	});
	test("a stale rule hash leaves the construct uncovered", () => {
		const stale = rule.map((item) => ({ ...item, schemaSha256: "0".repeat(64) }));
		expect(validateBody(klein, { prompt: "A fox", size: "3:2" }, stale)).toEqual([
			"catalog: size is not offered: oneOf",
			"API: size is not offered: oneOf",
		]);
		expect(validateBody(klein, { prompt: "A fox" }, stale)).toEqual([]);
	});
});

describe("Seedream 4.5 and 5.0 Lite listed sizes", () => {
	const cases = [
		["seedream-4.5", "4K"],
		["seedream-4.5-edit", "4K"],
		["seedream-5.0-lite", "3K"],
		["seedream-5.0-lite-edit", "3K"],
	] as const;
	test.each(cases)("%s: a hash-bound rule replaces the size oneOf in both schemas", (model) => {
		const schemas = row(model);
		const rules = reviewedRules.filter(
			(rule) =>
				rule.schemaSha256 === schemas.catalog.sha256 || rule.schemaSha256 === schemas.rest?.sha256,
		);
		expect(rules.map(({ source }) => source).sort()).toEqual(["catalog", "rest"]);
		for (const rule of rules) {
			expect(rule.field).toBe("size");
			expect(rule.custom).toEqual({
				state: "unknown",
				reason: "custom sizes: no documented range or tier",
				question: 11,
			});
		}
		expect(
			uncovered(schemas.catalog.schema, { ...schemas.catalog, source: "catalog", rules }),
		).toEqual([]);
	});
	test.each(cases)(
		"%s: a listed value passes; unlisted, WIDTHxHEIGHT and the object form are refused",
		(model, tier) => {
			const schemas = row(model);
			const body = (size: unknown) => ({ prompt: "A heron at dawn", size });
			for (const size of ["2K", tier, "16:9", "21:9"])
				expect(validateBody(schemas, body(size), reviewedRules)).toEqual([]);
			const both = (error: string) => [`catalog: size ${error}`, `API: size ${error}`];
			expect(validateBody(schemas, body("5:4"), reviewedRules)).toEqual(
				both("is not a listed size"),
			);
			expect(validateBody(schemas, body("2304x1728"), reviewedRules)).toEqual(
				both("is a custom size, which Siluet does not send (question 11)"),
			);
			expect(validateBody(schemas, body({ width: 2304, height: 1728 }), reviewedRules)).toEqual(
				both("is not a listed size"),
			);
		},
	);
});

describe("gpt-image-2 size", () => {
	const presets = ["auto", "1:1", "2:3", "3:2", "4:3", "3:4", "4:5", "5:4", "16:9", "9:16", "21:9"];
	test.each(["gpt-image-2", "gpt-image-2-edit"])(
		"%s: a construct-free rule types the 11 presets in both schemas",
		(model) => {
			const schemas = row(model);
			const rules = reviewedRules.filter(
				(rule) =>
					rule.schemaSha256 === schemas.catalog.sha256 ||
					rule.schemaSha256 === schemas.rest?.sha256,
			);
			expect(rules.map(({ source, field, values }) => [source, field, values])).toEqual([
				["catalog", "size", presets],
				["rest", "size", presets],
			]);
			const body = (size: string, resolution?: string) => ({
				prompt: "A lighthouse at dusk",
				size,
				...(resolution && { resolution }),
			});
			for (const size of presets)
				expect(validateBody(schemas, body(size), reviewedRules)).toEqual([]);
			expect(validateBody(schemas, body("16:9", "2K"), reviewedRules)).toEqual([]);
			expect(validateBody(schemas, body("auto", "1K"), reviewedRules)).toEqual([]);
			const both = (error: string) => [`catalog: size ${error}`, `API: size ${error}`];
			expect(validateBody(schemas, body("7:3"), reviewedRules)).toEqual(
				both("is not a listed size or a canonical WIDTHxHEIGHT"),
			);
			expect(validateBody(schemas, body("4K"), reviewedRules)).toEqual(
				both("is not a listed size or a canonical WIDTHxHEIGHT"),
			);
			for (const resolution of ["2K", "4K"])
				expect(validateBody(schemas, body("auto", resolution), reviewedRules)).toEqual(
					both("auto always uses 1K resolution"),
				);
			// A preset other than 16:9, 9:16 or 21:9 is downgraded to 2K at 4K, so 4K is refused there.
			for (const size of ["16:9", "9:16", "21:9"])
				expect(validateBody(schemas, body(size, "4K"), reviewedRules)).toEqual([]);
			expect(validateBody(schemas, body("1:1", "4K"), reviewedRules)).toEqual(
				both("4K applies only to 16:9, 9:16, 21:9 or a 3840-pixel edge"),
			);
		},
	);

	// The pinned page (SHA-256 991a81b6…), "Custom Size Constraints" and "Resolution Rules".
	const schemas = row("gpt-image-2");
	const custom = (size: string, resolution?: string) =>
		validateBody(
			schemas,
			{ prompt: "A lighthouse at dusk", size, ...(resolution && { resolution }) },
			reviewedRules,
		);
	test.each([
		["2304x1536", "2K"],
		["1024x640", "2K"], // 655,360 pixels, the documented minimum
		["3840x2160", "2K"], // 8,294,400 pixels, the documented maximum, at the 3,840 edge
		["3840x2160", "4K"],
		["2160x3840", "4K"],
		["3840x1280", "2K"], // an aspect ratio of exactly 3:1
		["1280x3840", "4K"],
	])("a documented custom size %s passes at %s", (size, resolution) => {
		expect(custom(size, resolution)).toEqual([]);
	});
	test.each([
		["2304x1536", undefined, "needs resolution 2K or 4K"],
		["2304x1536", "1K", "needs resolution 2K or 4K"],
		["2300x1536", "2K", "has a side not divisible by 16"],
		["3856x1088", "2K", "has an edge over 3840 pixels"],
		["2400x784", "2K", "has an aspect ratio over 3:1"],
		["1008x640", "2K", "has fewer than 655,360 pixels"],
		["3840x2176", "2K", "has more than 8,294,400 pixels"],
		["2304x1536", "4K", "4K applies only to 16:9, 9:16, 21:9 or a 3840-pixel edge"],
		["02304x1536", "2K", "is not a listed size or a canonical WIDTHxHEIGHT"],
		["2304X1536", "2K", "is not a listed size or a canonical WIDTHxHEIGHT"],
		[" 2304x1536", "2K", "is not a listed size or a canonical WIDTHxHEIGHT"],
	])("a custom size %s at %s is refused: %s", (size, resolution, error) => {
		expect(custom(size, resolution)).toEqual([`catalog: size ${error}`, `API: size ${error}`]);
	});
});

describe("both schemas", () => {
	test("gpt-image-2.6-fixed with resolution fails the closed API input and passes without it", () => {
		const fixed = row("gpt-image-2.6-fixed");
		expect(validateBody(fixed, { prompt: "A lamp", resolution: "1K" })).toEqual([
			"API: input does not accept resolution",
		]);
		expect(validateBody(fixed, { prompt: "A lamp" })).toEqual([]);
	});
	test.each(["protect_text", "synthesis_on_image", "translate_on_image"])(
		"poyo-ai/image-translator with %s fails the closed API input",
		(field) => {
			const translator = row("poyo-ai/image-translator");
			const body = { image_urls: ["https://img.example/sign.png"], target_language: "en" };
			expect(validateBody(translator, { ...body, [field]: 1 })).toEqual([
				`API: input does not accept ${field}`,
			]);
			expect(validateBody(translator, body)).toEqual([]);
		},
	);
	test("a disputed value fails and a shared one passes (seedream-4.5 n)", () => {
		const seedream = row("seedream-4.5");
		expect(validateBody(seedream, { prompt: "A quiet harbour", n: 1 })).toEqual([]);
		expect(validateBody(seedream, { prompt: "A quiet harbour", n: 6 })).toEqual([]);
		expect(validateBody(seedream, { prompt: "A quiet harbour", n: 7 })).toEqual([
			"API: n is above 6",
		]);
		expect(validateBody(seedream, { prompt: "A quiet harbour", n: 16 })).toEqual([
			"catalog: n is above 15",
			"API: n is above 6",
		]);
	});
	test("a row without an OpenAPI spec validates against the catalog alone", () => {
		const fixed = row("gpt-image-2.6-fixed");
		expect(validateBody({ ...fixed, rest: null }, { prompt: "A lamp", resolution: "1K" })).toEqual(
			[],
		);
	});
});

describe("combination rules", () => {
	test("qwen-image-2.1 refuses a transparent background with jpeg against both schemas", () => {
		const schemas = row("qwen-image-2.1");
		const body = (background: string, output_format: string) => ({
			prompt: "A lantern on a table",
			background,
			output_format,
			size: "1:1",
		});
		expect(validateBody(schemas, body("transparent", "jpeg"))).toEqual([
			"catalog: input matches a forbidden combination",
			"API: input matches a forbidden combination",
		]);
		for (const [background, format] of [
			["transparent", "png"],
			["transparent", "webp"],
			["opaque", "jpeg"],
		])
			expect(validateBody(schemas, body(background, format))).toEqual([]);
		// `auto` follows a reference image, so a text-to-image body refuses it.
		expect(validateBody(schemas, { ...body("opaque", "png"), size: "auto" })).not.toEqual([]);
	});
});

describe("effective defaults", () => {
	test("agree only when every source lists the field with the same default", () => {
		const fixed = row("gpt-image-2.6-fixed");
		const sources = [fixed.catalog.schema, fixed.rest?.schema as Schema];
		expect(effectiveDefault(sources, "resolution")).toEqual({
			state: "unresolved",
			reason: "one source",
		});
		expect(effectiveDefault(sources, "size")).toEqual({ state: "resolved", value: "1:1" });
		expect(effectiveDefault([fixed.catalog.schema], "resolution")).toEqual({
			state: "resolved",
			value: "1K",
		});
		expect(effectiveDefault(sources, "prompt")).toEqual({ state: "unresolved", reason: "missing" });
		const disputed = [
			object({ a: { type: "string", default: "x" } }),
			object({ a: { type: "string", default: "y" } }),
		];
		expect(effectiveDefault(disputed, "a")).toEqual({ state: "unresolved", reason: "disputed" });
	});
});

describe("closed-absent image size rules (G6)", () => {
	const check = (model: string, body: Record<string, unknown>) =>
		validateBody(row(model), { prompt: "A heron at dawn", ...body }, reviewedRules);
	const both = (field: string, error: string) => [
		`catalog: ${field} ${error}`,
		`API: ${field} ${error}`,
	];
	const flareSizes = [
		"auto",
		"1:1",
		"2:3",
		"3:2",
		"4:3",
		"3:4",
		"4:5",
		"5:4",
		"16:9",
		"9:16",
		"21:9",
	];
	const notListed = "is neither a listed size nor a canonical WIDTHxHEIGHT";

	describe.each([
		"gpt-image-2.5-flare",
		"gpt-image-2.5-sunburst",
		"gpt-image-2.6-flare",
		"gpt-image-2.6-sunburst",
	])("%s", (model) => {
		test("listed sizes pass, and an unlisted one, non-canonical WxH and each failing check fail", () => {
			for (const size of flareSizes) expect(check(model, { size })).toEqual([]);
			for (const size of ["2304x1536", "1024x640", "3840x2160", "3840x1280"])
				expect(check(model, { size })).toEqual([]);
			expect(check(model, { size: "7:3" })).toEqual(both("size", notListed));
			expect(check(model, { size: "1024 X 768" })).toEqual(both("size", notListed));
			expect(check(model, { size: "2300x1536" })).toEqual(
				both("size", "has a side not divisible by 16"),
			);
			expect(check(model, { size: "3856x1088" })).toEqual(
				both("size", "has a side over 3840 pixels"),
			);
			expect(check(model, { size: "2400x784" })).toEqual(
				both("size", "has an aspect ratio over 3:1"),
			);
			expect(check(model, { size: "1008x640" })).toEqual(
				both("size", "has fewer than 655,360 pixels"),
			);
			expect(check(model, { size: "3840x2176" })).toEqual(
				both("size", "has more than 8,294,400 pixels"),
			);
		});
		test("auto refuses 2K and 4K while the sources disagree, and takes 1K", () => {
			expect(check(model, { size: "auto", resolution: "1K" })).toEqual([]);
			for (const resolution of ["2K", "4K"])
				expect(check(model, { size: "auto", resolution })).toEqual(
					both(
						"size",
						"auto is billed at 1K, and Poyo.ai's sources disagree whether it takes 2K or 4K",
					),
				);
			expect(check(model, { size: "16:9", resolution: "4K" })).toEqual([]);
		});
		test("transparent requires png or webp", () => {
			for (const output_format of ["png", "webp"])
				expect(check(model, { background: "transparent", output_format })).toEqual([]);
			expect(check(model, { background: "transparent", output_format: "jpeg" })).toEqual(
				both("background", "transparent requires png or webp output"),
			);
			expect(check(model, { background: "opaque", output_format: "jpeg" })).toEqual([]);
		});
	});

	test.each(["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"])(
		"%s: output_compression is refused unless the format is jpeg or webp",
		(model) => {
			for (const output_format of ["jpeg", "webp"])
				expect(check(model, { output_format, output_compression: 80 })).toEqual([]);
			expect(check(model, { output_format: "png", output_compression: 80 })).toEqual(
				both("output_compression", "is allowed only with output_format jpeg or webp"),
			);
			expect(check(model, { output_format: "png" })).toEqual([]);
		},
	);

	test.each(["mai-image-2.6", "mai-image-2.6-flash"])(
		"%s: ratios or the documented custom range",
		(model) => {
			for (const size of ["1:1", "4:3", "16:9", "1536x1536", "3072x768"])
				expect(check(model, { size })).toEqual([]);
			expect(check(model, { size: "21:9" })).toEqual(both("size", notListed));
			expect(check(model, { size: "1520x1536" })).toEqual(
				both("size", "has a side not divisible by 32"),
			);
			expect(check(model, { size: "736x1024" })).toEqual(
				both("size", "has a side under 768 pixels"),
			);
			expect(check(model, { size: "1568x1568" })).toEqual(
				both("size", "has more than 2,359,296 pixels"),
			);
		},
	);

	test.each(["mai-image-2.7", "mai-image-2.7-flash"])(
		"%s: ratios, custom range and transparent",
		(model) => {
			for (const size of ["1:1", "9:16", "2048x2048", "3072x1344"])
				expect(check(model, { size })).toEqual([]);
			expect(check(model, { size: "2040x2048" })).toEqual(
				both("size", "has a side not divisible by 16"),
			);
			expect(check(model, { size: "752x1024" })).toEqual(
				both("size", "has a side under 768 pixels"),
			);
			expect(check(model, { size: "2064x2048" })).toEqual(
				both("size", "has more than 4,194,304 pixels"),
			);
			expect(check(model, { background: "transparent", output_format: "jpeg" })).toEqual(
				both("background", "transparent requires png or webp output"),
			);
			expect(check(model, { background: "transparent", output_format: "webp" })).toEqual([]);
		},
	);

	describe("Ideogram", () => {
		const image = (urls: string[] = ["https://media.example/a.png"]) => ({ image_urls: urls });
		test("ideogram-v4.5-edit: auto, the listed sizes and its custom range on a regular unmasked edit", () => {
			const model = "ideogram-v4.5-edit";
			const edit = (body: Record<string, unknown>) => check(model, { ...image(), ...body });
			for (const size of ["auto", "1:1", "1:1 HD", "16:9", "2048x2048", "3072x512"])
				expect(edit({ size, edit_precision: "regular" })).toEqual([]);
			expect(edit({ size: "7:3" })).toEqual(both("size", notListed));
			expect(edit({ size: "1024 X 768" })).toEqual(both("size", notListed));
			expect(edit({ size: "1000x1024" })).toEqual(both("size", "has a side not divisible by 32"));
			expect(edit({ size: "224x1024" })).toEqual(both("size", "has a side under 256 pixels"));
			expect(edit({ size: "2080x2048" })).toEqual(both("size", "has more than 4,194,304 pixels"));
			expect(edit({ size: "1600x256" })).toEqual(both("size", "has an aspect ratio over 6:1"));
			// edit_precision high forces auto: listed ratios and custom sizes are both refused.
			expect(edit({ size: "auto", edit_precision: "high" })).toEqual([]);
			for (const size of ["16:9", "1024x1024"])
				expect(edit({ size, edit_precision: "high" })).toEqual(
					both("input", "allows only size auto with edit_precision high"),
				);
			// A mask forces auto and at most three references.
			const mask = { mask_url: "https://media.example/m.png" };
			expect(edit({ ...mask, size: "1024x1024" })).toEqual(
				both("input", "allows only size auto with a mask"),
			);
			const four = Array.from({ length: 4 }, (_, i) => `https://media.example/r${i}.png`);
			expect(edit({ ...mask, reference_image_urls: four })).toEqual(
				both("input", "allows at most three reference images with a mask"),
			);
			expect(edit({ reference_image_urls: four })).toEqual([]);
			// Only public URLs: a data URI is refused on every URL field (catalog pattern).
			// The REST input's `format: uri` accepts a data URI; the catalog's pattern rule refuses it.
			expect(edit({ image_urls: ["data:image/png;base64,AAAA"] })).toEqual([
				"catalog: image_urls is a data:image URI, which Siluet never sends",
			]);
			expect(edit({ mask_url: "data:image/png;base64,AAAA" })).toContain(
				"catalog: mask_url is a data:image URI, which Siluet never sends",
			);
		});
		test.each(["ideogram-v4.6", "ideogram-v4.6-edit"])("%s: sizes and very_low", (model) => {
			const edit = model.endsWith("-edit");
			const body = (extra: Record<string, unknown>) =>
				check(model, { ...(edit && image()), ...extra });
			for (const size of ["auto", "1:1", "1:1 HD", "4:3", "16:9", "4096x4096", "4096x704"])
				expect(body({ size })).toEqual([]);
			expect(body({ size: "7:3" })).toEqual(both("size", notListed));
			expect(body({ size: "1024 X 768" })).toEqual(both("size", notListed));
			expect(body({ size: "1000x1024" })).toEqual(both("size", "has a side not divisible by 32"));
			expect(body({ size: "224x1024" })).toEqual(both("size", "has a side under 256 pixels"));
			expect(body({ size: "4128x4096" })).toEqual(both("size", "has a side over 4096 pixels"));
			expect(body({ size: "4096x640" })).toEqual(both("size", "has an aspect ratio over 6:1"));
			// very_low follows the documentation: refused only on an explicit size above 4,194,304 px.
			for (const size of ["auto", "1:1", "1:1 HD", "16:9", "2048x2048"])
				expect(body({ size, quality: "very_low" })).toEqual([]);
			expect(body({ size: "2080x2048", quality: "very_low" })).toEqual(
				both("quality", "very_low is not available above 4,194,304 pixels"),
			);
			expect(body({ size: "2080x2048", quality: "low" })).toEqual([]);
		});
		test("ideogram-v4.6-edit: high forces auto and refuses background; URLs keep the base64 form", () => {
			const model = "ideogram-v4.6-edit";
			const edit = (extra: Record<string, unknown>) => check(model, { ...image(), ...extra });
			expect(edit({ size: "16:9", edit_precision: "regular", background: "transparent" })).toEqual(
				[],
			);
			for (const size of ["16:9", "1024x1024"])
				expect(edit({ size, edit_precision: "high" })).toEqual(
					both("input", "allows only size auto with edit_precision high"),
				);
			expect(edit({ edit_precision: "high", background: "opaque" })).toEqual(
				both("input", "refuses background with edit_precision high"),
			);
			expect(edit({ context_window: "auto" })).toEqual(
				both("input", "needs mask_url and edit_precision high for context_window auto"),
			);
			expect(edit({ image_urls: ["data:image/png,AAAA"] })).toEqual(
				both("image_urls", "does not match the data:image/<type>;base64, form"),
			);
			expect(edit({ image_urls: ["data:image/png;base64,AAAA"] })).toEqual(
				both("image_urls", "is a data:image URI, which Siluet never sends"),
			);
			expect(edit({ reference_image_urls: ["data:image/png,AAAA"] })).toEqual(
				both("reference_image_urls", "does not match the data:image/<type>;base64, form"),
			);
		});
	});

	test("minimax-h3-image: ten ratios, auto and custom sizes up to 20 MP within 1:3–3:1", () => {
		for (const size of ["auto", "1:1", "21:9", "2560x1440", "5472x3648", "810x810"])
			expect(check("minimax-h3-image", { size })).toEqual([]);
		expect(check("minimax-h3-image", { size: "7:3" })).toEqual(both("size", notListed));
		expect(check("minimax-h3-image", { size: "1024 X 768" })).toEqual(both("size", notListed));
		expect(check("minimax-h3-image", { size: "800x800" })).toEqual(
			both("size", "has fewer than 655,360 pixels"),
		);
		expect(check("minimax-h3-image", { size: "5480x3650" })).toEqual(
			both("size", "has more than 20,000,000 pixels"),
		);
		expect(check("minimax-h3-image", { size: "3100x1024" })).toEqual(
			both("size", "has an aspect ratio over 3:1"),
		);
	});

	test("kling-4.0-image: enable_sequential true never goes with n: 1", () => {
		expect(check("kling-4.0-image", { enable_sequential: false, n: 1 })).toEqual([]);
		expect(check("kling-4.0-image", { enable_sequential: true, n: 1 })).toEqual(
			both("input", "enable_sequential true needs n from 2 to 10"),
		);
		expect(check("kling-4.0-image", { enable_sequential: true, n: 4 })).toEqual([]);
	});

	test("kling-4.0-image: n = 10 belongs to the series, so text and edit stop at 9", () => {
		const kling = row("kling-4.0-image");
		const on = (operation: string, body: Record<string, unknown>) =>
			validateBody(kling, { prompt: "A heron at dawn", ...body }, reviewedRules, {
				model: "kling-4.0-image",
				operation,
			});
		const image = { image_urls: ["https://media.example/a.png"] };
		for (const [operation, extra] of [
			["text-to-image", {}],
			["reference-image-edit", image],
		] as const) {
			for (const n of [1, 9])
				expect(on(operation, { ...extra, enable_sequential: false, n })).toEqual([]);
			expect(on(operation, { ...extra, enable_sequential: false, n: 10 })).toEqual(
				both("n", "is above 9 without enable_sequential"),
			);
			// The omitted flag defaults to false.
			expect(on(operation, { ...extra, n: 10 })).toEqual(
				both("n", "is above 9 without enable_sequential"),
			);
		}
		expect(on("sequential-image-set", { enable_sequential: true, n: 10 })).toEqual([]);
	});

	test("a stale schema hash uncovers the construct again", () => {
		const flare = row("gpt-image-2.5-flare");
		const stale = reviewedRules.map((rule) =>
			rule.schemaSha256 === flare.catalog.sha256 ? { ...rule, schemaSha256: "f".repeat(64) } : rule,
		);
		expect(validateBody(flare, { prompt: "A heron", size: "1:1" }, stale)).toContain(
			'catalog: size is not offered: pattern "^(?:auto|1:1|2:3|3:2|4:3|3:4|4:5|5:4|16:9|9:16|21:9|\\\\s*\\\\d+\\\\s*[xX]\\\\s*\\\\d+\\\\s*)$"',
		);
	});
});
