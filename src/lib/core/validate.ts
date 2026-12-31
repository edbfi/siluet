import { isObject, type Json } from "./json";
import type { JsonSchema, SchemaType } from "./schema";

type Path = (string | number)[];
export type Issue = {
	path: Path;
	/** Names of other options stand in backticks, as the schema spells them. */
	message: string;
	/** Nothing is wrong yet: a required value is not there. Any one of these places can take it. */
	missing?: Path[];
	/** Only the length of a text is wrong. */
	length?: true;
};

/** Longer patterns are not run, and longer texts are not matched against a pattern. */
const patternLimit = 300;
const patternTextLimit = 2_000;
const issueLimit = 50;

/** Everything about `value` that the schema does not allow. An empty list means that it fits. */
export function validate(schema: JsonSchema, value: Json): Issue[] {
	return check(schema, value, []).slice(0, issueLimit);
}

function check(schema: JsonSchema, value: Json, path: Issue["path"]): Issue[] {
	const issues: Issue[] = [];
	const report = (message: string) => issues.push({ path, message });

	const types = schema.type === undefined ? [] : [schema.type].flat();
	if (types.length && !types.some((type) => hasType(value, type)))
		return [{ path, message: `must be ${list(types.map((type) => typeNames[type]))}` }];
	if (schema.enum && !schema.enum.some((choice) => same(choice, value)))
		report(`must be ${list(schema.enum.map(show))}`);
	if (schema.const !== undefined && !same(schema.const, value))
		report(`must be ${show(schema.const)}`);

	if (typeof value === "string") issues.push(...checkText(schema, value, path));
	if (typeof value === "number") issues.push(...checkNumber(schema, value, path));
	if (Array.isArray(value)) issues.push(...checkList(schema, value, path));
	if (isObject(value)) issues.push(...checkObject(schema, value, path));

	for (const part of schema.allOf ?? []) issues.push(...check(part, value, path));
	for (const forms of [schema.anyOf, schema.oneOf]) {
		if (!forms?.length) continue;
		const results = forms.map((form) => check(form, value, path));
		const fits = results.filter((result) => !result.length).length;
		if (!fits) issues.push(...nearest(results));
		if (fits > 1 && forms === schema.oneOf)
			report("matches several forms where only one may apply");
	}
	if (schema.not && !check(schema.not, value, path).length)
		issues.push(forbidden(schema.not, value, path));
	if (schema.if) {
		const branch = check(schema.if, value, path).length ? schema.else : schema.then;
		if (branch) issues.push(...check(branch, value, path));
	}
	return issues;
}

function checkText(schema: JsonSchema, value: string, path: Issue["path"]): Issue[] {
	const issues: Issue[] = [];
	const length = [...value].length;
	if (schema.minLength !== undefined && length < schema.minLength)
		issues.push({
			path,
			message:
				schema.minLength === 1
					? "must not be empty"
					: `must have at least ${schema.minLength} characters`,
			length: true,
		});
	if (schema.maxLength !== undefined && length > schema.maxLength)
		issues.push({
			path,
			message: `must have at most ${schema.maxLength} characters`,
			length: true,
		});
	if (schema.format === "uri" && !URL.canParse(value))
		issues.push({ path, message: "must be a full address, such as https://example.com/file" });
	if (
		schema.pattern !== undefined &&
		value.length <= patternTextLimit &&
		isSafePattern(schema.pattern) &&
		!new RegExp(schema.pattern, "u").test(value)
	)
		issues.push({ path, message: "does not have the expected format" });
	return issues;
}

function checkNumber(schema: JsonSchema, value: number, path: Issue["path"]): Issue[] {
	const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf } = schema;
	const issues: Issue[] = [];
	const report = (message: string) => issues.push({ path, message });
	if (minimum !== undefined && value < minimum) report(`must be at least ${minimum}`);
	if (maximum !== undefined && value > maximum) report(`must be at most ${maximum}`);
	if (exclusiveMinimum !== undefined && value <= exclusiveMinimum)
		report(`must be more than ${exclusiveMinimum}`);
	if (exclusiveMaximum !== undefined && value >= exclusiveMaximum)
		report(`must be less than ${exclusiveMaximum}`);
	if (multipleOf) {
		const steps = value / multipleOf;
		if (Math.abs(steps - Math.round(steps)) > 1e-9) report(`must be a multiple of ${multipleOf}`);
	}
	return issues;
}

function checkList(schema: JsonSchema, value: Json[], path: Issue["path"]): Issue[] {
	const { minItems, maxItems, items, contains } = schema;
	const issues: Issue[] = [];
	const report = (message: string) => issues.push({ path, message });
	if (minItems !== undefined && value.length < minItems)
		report(`must have at least ${count(minItems)}`);
	if (maxItems !== undefined && value.length > maxItems)
		report(`must have at most ${count(maxItems)}`);
	if (items)
		for (const [at, item] of value.entries()) issues.push(...check(items, item, [...path, at]));
	if (contains) {
		const { minContains = 1, maxContains = Number.POSITIVE_INFINITY } = schema;
		const matching = value.filter((item) => !check(contains, item, path).length).length;
		if (matching < minContains) report("is missing a required kind of entry");
		if (matching > maxContains) report(`has more than ${maxContains} entries of one kind`);
	}
	return issues;
}

function checkObject(
	schema: JsonSchema,
	value: Record<string, Json>,
	path: Issue["path"],
): Issue[] {
	const issues: Issue[] = [];
	for (const name of schema.required ?? [])
		if (!Object.hasOwn(value, name)) {
			const place = [...path, name];
			issues.push({ path: place, message: "is required", missing: [place] });
		}
	for (const [name, entry] of Object.entries(value)) {
		const at = [...path, name];
		if (schema.properties && Object.hasOwn(schema.properties, name)) {
			const property = schema.properties[name];
			if (property) issues.push(...check(property, entry, at));
		} else if (schema.additionalProperties === false)
			issues.push({ path: at, message: "is not an option of this model" });
		else if (isObject(schema.additionalProperties))
			issues.push(...check(schema.additionalProperties as JsonSchema, entry, at));
	}
	return issues;
}

const typeNames: Record<SchemaType, string> = {
	string: "text",
	number: "a number",
	integer: "a whole number",
	boolean: "true or false",
	object: "a group of options",
	array: "a list",
	null: "null",
};

function hasType(value: Json, type: SchemaType) {
	if (type === "null") return value === null;
	if (type === "array") return Array.isArray(value);
	if (type === "object") return isObject(value);
	if (type === "integer") return Number.isInteger(value);
	return typeof value === type;
}

function same(a: Json, b: Json): boolean {
	if (Array.isArray(a) && Array.isArray(b))
		return a.length === b.length && a.every((item, at) => same(item, b[at] as Json));
	if (isObject(a) && isObject(b)) {
		const names = Object.keys(a);
		return (
			names.length === Object.keys(b).length &&
			names.every((name) => Object.hasOwn(b, name) && same(a[name] as Json, b[name] as Json))
		);
	}
	return a === b;
}

const isFirst = (place: Path, at: number, places: Path[]) =>
	places.findIndex((other) => same(other, place)) === at;

/** What to say when no form fits. Forms that each lack one value are a choice between those. */
function nearest(results: Issue[][]): Issue[] {
	const lacking = results.map(([issue, ...others]) => (others.length ? undefined : issue?.missing));
	const best = results.reduce((a, b) => (distance(b) < distance(a) ? b : a));
	return best[0] && lacking.every((places) => places !== undefined)
		? [{ ...best[0], missing: lacking.flat().filter(isFirst) }]
		: best;
}

/** Prefers the form that got furthest, so its message names the actual mistake. */
const distance = (issues: Issue[]) =>
	issues.length - Math.max(...issues.map((issue) => issue.path.length)) / 10;

const show = (value: Json) =>
	typeof value === "string" ? value || "empty" : JSON.stringify(value);
const count = (entries: number) => `${entries} ${entries === 1 ? "entry" : "entries"}`;

function list(words: string[]) {
	const shown = words.length > 20 ? [...words.slice(0, 20), "another listed value"] : words;
	return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} or ${shown.at(-1)}` : `${shown[0]}`;
}

/** A rule against options that are all still unset can only ask for one of them. */
function forbidden(schema: JsonSchema, value: Json, path: Path): Issue {
	const names = Object.keys(schema.properties ?? {});
	const onlyNames = names.length > 0 && Object.keys(schema).length === 1;
	if (onlyNames && isObject(value) && !names.some((name) => Object.hasOwn(value, name))) {
		const missing = names.map((name) => [...path, name]);
		return { path: missing[0] ?? path, message: "is required", missing };
	}
	return { path, message: describeForbidden(schema) };
}

const asCode = (name: string) => `\`${name}\``;

function describeForbidden(schema: JsonSchema): string {
	const names = (schema.required ?? []).map(asCode);
	if (Object.keys(schema).length === 1 && names.length === 1) return `must not include ${names[0]}`;
	if (Object.keys(schema).length === 1 && names.length > 1)
		return `must not include ${names.slice(0, -1).join(", ")} and ${names.at(-1)} together`;
	const forms = schema.anyOf?.map((form) => form.required ?? []) ?? [];
	if (forms.length && forms.every((form) => form.length === 1))
		return `must not include ${list(forms.flat().map(asCode))} here`;
	return "is a combination that this model does not allow";
}

/** One character of a pattern, as its source text. It `repeats` if it can match in several lengths. */
type Atom = { source: string; repeats: boolean; optional: boolean };

const variantLimit = 200;
const token = /\\.|\[(?:\\.|[^\]\\])*\]|\(\?:|[\s\S]/uy;
const quantifier = /(?:[*+?]|\{\d+(?:,\d*)?\})\??/uy;

/**
 * Whether a pattern from a provider can run without a risk of extreme running time. It refuses
 * repeated groups, look-around, back references, characters outside ASCII or named by a code, and two
 * repeats that can both match the same text.
 */
export function isSafePattern(pattern: string): boolean {
	if (pattern.length > patternLimit || /[^ -~]|\\[cpPux]/.test(pattern)) return false;
	try {
		new RegExp(pattern, "u");
		return expand(pattern).every(hasClearRepeats);
	} catch {
		return false;
	}
}

/** Every way through a pattern's alternatives. Throws on what is never allowed. */
function expand(pattern: string): Atom[][] {
	let at = 0;
	const next = (expression: RegExp) => {
		expression.lastIndex = at;
		const found = expression.exec(pattern)?.[0] ?? "";
		at += found.length;
		return found;
	};
	const alternatives = (): Atom[][] => {
		const finished: Atom[][] = [];
		let variants: Atom[][] = [[]];
		while (at < pattern.length && pattern[at] !== ")") {
			const part = next(token);
			if (part === "|") {
				finished.push(...variants);
				variants = [[]];
				continue;
			}
			const isGroup = part.startsWith("(");
			if ((part === "(" && pattern[at] === "?") || /^\\[1-9k]$/.test(part))
				throw new Error("Not allowed");
			const inner = isGroup ? alternatives() : [[]];
			if (isGroup) next(token);
			const count = next(quantifier);
			const repeats = count !== "" && !/^\{\d+\}/.test(count);
			const optional = /^(?:[*?]|\{0)/.test(count);
			if (isGroup && count && !/^\?/.test(count)) throw new Error("Not allowed");
			const isPosition = /^(?:[\^$]|\\[bB])$/.test(part);
			if (!isGroup && !isPosition) inner[0]?.push({ source: part, repeats, optional });
			if (isGroup && optional) inner.push([]);
			variants = variants.flatMap((before) => inner.map((after) => [...before, ...after]));
			if (variants.length + finished.length > variantLimit) throw new Error("Too many variants");
		}
		return [...finished, ...variants];
	};
	return alternatives();
}

/** Between two repeats that share a character there must be one that the first cannot match. */
function hasClearRepeats(atoms: Atom[]) {
	return atoms.every((atom, at) => {
		if (!atom.repeats) return true;
		for (const next of atoms.slice(at + 1)) {
			const shared = overlap(atom, next);
			if (next.repeats && shared) return false;
			if (!next.optional && !shared) return true;
		}
		return true;
	});
}

/**
 * Whether one character fits both. Trying the first 256 is enough: a pattern in plain ASCII cannot
 * tell any later character from the ones between 128 and 255.
 */
function overlap(a: Atom, b: Atom) {
	const [left, right] = [a, b].map(({ source }) => new RegExp(`^(?:${source})$`, "u"));
	for (let code = 0; code < 256; code++) {
		const character = String.fromCharCode(code);
		if (left?.test(character) && right?.test(character)) return true;
	}
	return false;
}
