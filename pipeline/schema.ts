import { isObject, type Json, type JsonObject } from "../src/lib/core/json";
import { isSafePattern } from "../src/lib/core/pattern";
import type { JsonSchema, SchemaType } from "../src/lib/core/schema";
import { validate } from "../src/lib/core/validate";

const depthLimit = 12;
const optionLimit = 200;
const textLimit = 6_000;
const choiceLimit = 500;
const types: SchemaType[] = ["string", "number", "integer", "boolean", "object", "array", "null"];

const numberKeys = [
	"minItems",
	"maxItems",
	"minContains",
	"maxContains",
	"minimum",
	"maximum",
	"exclusiveMinimum",
	"exclusiveMaximum",
	"multipleOf",
	"minLength",
	"maxLength",
] as const;
const partKeys = ["items", "then", "else"] as const;
const conditionKeys = ["contains", "not", "if"] as const;
const listKeys = ["oneOf", "anyOf", "allOf"] as const;

/**
 * Copies the understood part of a JSON Schema from an untrusted page. It throws on a shape that
 * would change what a request means, and drops and reports what is only unsafe or inconsistent.
 */
export function cleanSchema(
	raw: Json | undefined,
	report: (path: string[], text: string) => void,
	path: string[] = [],
	depth = 0,
): JsonSchema {
	const at = path.join(".") || "The request";
	if (!isObject(raw)) throw new Error(`${at} has no readable description`);
	if (depth > depthLimit) throw new Error(`${at} is nested too deeply`);
	if ("$ref" in raw) throw new Error(`${at} refers to another schema`);
	const clean = (part: Json | undefined, below = path) =>
		cleanSchema(part, report, below, depth + 1);
	/** A condition that lost a part would mean something else, so it is left out as a whole. */
	const conditions = (parts: Json[]) => {
		let isWhole = true;
		const cleaned = parts.map((part) =>
			cleanSchema(
				part,
				(below, text) => {
					isWhole = false;
					report(below, text);
				},
				path,
				depth + 1,
			),
		);
		return isWhole ? cleaned : [];
	};
	const schema: JsonSchema = {};

	if (raw.type !== undefined) {
		const names = [raw.type].flat() as SchemaType[];
		if (!names.length || names.some((name) => !types.includes(name)))
			throw new Error(`${at} has an unknown type`);
		schema.type = names.length === 1 ? names[0] : names;
	}
	for (const key of ["title", "description", "format"] as const)
		if (typeof raw[key] === "string" && raw[key]) schema[key] = raw[key].slice(0, textLimit);
	for (const key of numberKeys) if (typeof raw[key] === "number") schema[key] = raw[key];
	if (Array.isArray(raw.enum) && raw.enum.length > choiceLimit)
		report(path, "It has too many choices to list, so any value is accepted.");
	else if (Array.isArray(raw.enum) && raw.enum.length) schema.enum = raw.enum;
	for (const key of ["examples", "x-suggestions"] as const)
		if (Array.isArray(raw[key]) && raw[key].length) schema[key] = raw[key].slice(0, choiceLimit);
	if (raw.example !== undefined && !schema.examples) schema.examples = [raw.example];
	if (raw.const !== undefined) schema.const = raw.const;
	if (typeof raw.pattern === "string") {
		if (isSafePattern(raw.pattern)) schema.pattern = raw.pattern;
		else report(path, "Its text pattern could run too long, so it is left out.");
	}
	if (isObject(raw.properties)) {
		const entries = Object.entries(raw.properties);
		if (entries.length > optionLimit) throw new Error(`${at} has too many options`);
		schema.properties = {};
		for (const [name, property] of entries) {
			if (!/^[A-Za-z][\w.:-]{0,63}$/.test(name) || name === "constructor")
				throw new Error(`${at} has an unusable option name`);
			schema.properties[name] = clean(property, [...path, name]);
		}
	}
	if (Array.isArray(raw.required)) {
		const names = raw.required.filter((name) => typeof name === "string");
		if (names.length) schema.required = names;
	}
	if (typeof raw.additionalProperties === "boolean")
		schema.additionalProperties = raw.additionalProperties;
	else if (isObject(raw.additionalProperties))
		schema.additionalProperties = clean(raw.additionalProperties);
	for (const key of partKeys) if (raw[key] !== undefined) schema[key] = clean(raw[key]);
	for (const key of conditionKeys) {
		const [condition] = raw[key] === undefined ? [] : conditions([raw[key]]);
		if (condition) schema[key] = condition;
	}
	for (const key of listKeys) {
		const forms = Array.isArray(raw[key]) ? conditions(raw[key]) : [];
		if (forms.length) schema[key] = forms;
	}

	if (raw.default !== undefined && raw.default !== null) {
		if (validate(schema, raw.default).length)
			report(
				path,
				`Its documented default ${JSON.stringify(raw.default)} does not fit, so it is left out.`,
			);
		else schema.default = raw.default;
	}
	return schema;
}

/** Every named option with its path, outermost first. */
export function options(schema: JsonSchema, path: string[] = []): [string[], JsonSchema][] {
	const inner = schema.items ? options(schema.items, path) : [];
	return Object.entries(schema.properties ?? {})
		.flatMap(([name, property]): [string[], JsonSchema][] => [
			[[...path, name], property],
			...options(property, [...path, name]),
		])
		.concat(inner);
}

/** Lists whose entries each have a length, such as the shots of a video. The sum is not known here. */
export const listsOfLengths = (schema: JsonSchema) =>
	Object.entries(schema.properties ?? {}).flatMap(([name, { items }]) =>
		items?.properties?.duration ? [name] : [],
	);

/** An option by path. List entries are looked through. */
export function findOption(schema: JsonSchema, path: string[]): JsonSchema | undefined {
	let option: JsonSchema | undefined = schema;
	for (const name of path) {
		const properties: JsonSchema["properties"] = option?.properties ?? option?.items?.properties;
		option = properties && Object.hasOwn(properties, name) ? properties[name] : undefined;
	}
	return option;
}

/** Every single value inside price data or an option, with the names that lead to it. */
export function leaves(value: Json | undefined, path: string[] = []): [string[], Json][] {
	if (value === undefined || value === null) return [];
	if (Array.isArray(value)) return value.flatMap((item) => leaves(item, path));
	if (!isObject(value)) return [[path, value]];
	return Object.entries(value).flatMap(([name, inner]) => leaves(inner, [...path, name]));
}

const mediaWords = {
	image: /image|frame|photo|mask|input_reference/,
	video: /video|clip/,
	audio: /audio|sound|voice/,
};
export type Media = keyof typeof mediaWords;

/**
 * Options that take the address of a file, by the kind that their name and the roles beside them state.
 * `unclear` are those that state no kind, or several.
 */
export function mediaPaths(schema: JsonSchema, kind: Media | "unclear"): string[][] {
	return options(schema)
		.filter(([path, option]) => {
			const holds = [option.type].flat().includes("array") ? option.items?.type : option.type;
			const last = (path.at(-1) ?? "").toLowerCase();
			const isAddress =
				(/urls?$/.test(last) && !/callback|webhook|^wm_/.test(last)) ||
				/^(?:reference_?)?(?:image|video|audio)s?$|^(?:first|last)_?frame(?:_image)?$|^input_reference$/.test(
					last,
				);
			if (!isAddress || ![holds].flat().includes("string")) return false;
			const texts = [path.join("_"), ...rolesBeside(schema, path)].map((text) =>
				text.toLowerCase(),
			);
			const kinds = (Object.keys(mediaWords) as Media[]).filter((name) =>
				texts.some((text) => mediaWords[name].test(text)),
			);
			return kinds.length === 1 ? kinds[0] === kind : kind === "unclear";
		})
		.map(([path]) => path);
}

/** The roles that an entry with a file can have, such as `reference_video`. */
function rolesBeside(schema: JsonSchema, path: string[]) {
	const group = path.slice(0, -1).join(".");
	return options(schema)
		.filter(
			([other]) =>
				/^(?:role|type)$/.test(other.at(-1) ?? "") && other.slice(0, -1).join(".") === group,
		)
		.flatMap(([, option]) =>
			[...(option.enum ?? []), ...(option["x-suggestions"] ?? [])].map(String),
		);
}

/** Marks an option that no text describes. */
export const onlyInExample = "Shown only in an example.";

/** Two descriptions of the same request. Throws when they contradict each other. */
export function mergeSchemas(a: JsonSchema, b: JsonSchema, path = "The request"): JsonSchema {
	if (a.description === onlyInExample) return b;
	if (b.description === onlyInExample) return a;
	const kinds = [a, b].map((part) => [part.type ?? []].flat().sort().join());
	if (kinds[0] && kinds[1] && kinds[0] !== kinds[1])
		throw new Error(`${path} is ${kinds[0]} on one page and ${kinds[1]} on another`);
	const merged: JsonSchema = { ...b, ...a };
	const union = (key: "enum" | "x-suggestions") => {
		const values = [...(a[key] ?? []), ...(b[key] ?? [])];
		const seen = new Set(values.map((value) => JSON.stringify(value)));
		return [...seen].map((value) => JSON.parse(value) as Json);
	};
	// A list that only one page gives is not the whole truth.
	if (a.enum && b.enum) merged.enum = union("enum");
	else delete merged.enum;
	const suggestions = [...union("x-suggestions"), ...(merged.enum ? [] : union("enum"))];
	if (suggestions.length) merged["x-suggestions"] = suggestions;
	if (JSON.stringify(a.default) !== JSON.stringify(b.default)) delete merged.default;
	merged.required = a.required?.filter((name) => b.required?.includes(name));
	if (!merged.required?.length) delete merged.required;
	if (a.properties || b.properties) {
		merged.properties = { ...a.properties };
		for (const [name, property] of Object.entries(b.properties ?? {})) {
			const known = a.properties?.[name];
			merged.properties[name] = known ? mergeSchemas(known, property, name) : property;
		}
	}
	if (a.items && b.items) merged.items = mergeSchemas(a.items, b.items, path);
	return merged;
}

export const asObject = (value: unknown): JsonObject => (isObject(value) ? value : {});
