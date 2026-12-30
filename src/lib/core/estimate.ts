import { isObject, type Json, type JsonObject } from "./json";
import type { Estimate, Price, PriceRule } from "./price";
import type { JsonSchema } from "./schema";
import { validate } from "./validate";

export type Request = {
	input: JsonObject;
	/** The model's input schema, for its defaults and limits. */
	schema: JsonSchema;
	/** Length in seconds of each attached clip, by the text that stands for it in the input. */
	clipSeconds?: Record<string, number>;
	/** Collects the paths of the fields whose missing value makes a part unknown. */
	unset?: string[][];
};

/** What a request costs, or the provider's own words when anything it depends on is not known. */
export function estimate(price: Price, request: Request): Estimate {
	const total = price.rule && calculate(price.rule, request);
	return typeof total === "number" && Number.isFinite(total) && total >= 0
		? {
				known: true,
				amount: Number(total.toFixed(6)),
				currency: price.currency,
				basis: price.basis,
			}
		: { known: false, text: price.text };
}

/** More combinations of values are not tried. */
const trialLimit = 2_000;

/**
 * The unset fields that keep a request from having a total, by path. They are named only when every
 * value that the model accepts for them gives one. Otherwise there is nothing sure to say.
 */
export function unsetForPrice(price: Price, request: Request): string[][] {
	const { schema } = request;
	const refusals = (input: JsonObject) =>
		validate(schema, input).filter(({ missing }) => !missing).length;
	const before = refusals(request.input);
	const isAccepted = (input: JsonObject) => refusals(input) <= before;
	const fields = new Map<string, string[]>();
	let trials = [request.input];
	for (;;) {
		const unset: string[][] = [];
		const isKnown = (input: JsonObject) => estimate(price, { ...request, input, unset }).known;
		if (trials.every((input) => !isAccepted(input) || isKnown(input)))
			return trials.some(isAccepted) ? [...fields.values()] : [];
		const next = unset.find((path) => !fields.has(path.join(".")));
		const values = next ? acceptable(propertyAt(schema, next)) : [];
		if (!next || !values.length || trials.length * values.length > trialLimit) return [];
		fields.set(next.join("."), next);
		trials = trials.flatMap((input) => values.map((value) => withValue(input, next, value)));
	}
}

/** `undefined` means unknown, which makes everything that depends on it unknown too. */
function calculate(rule: PriceRule, request: Request): Json | undefined {
	const number = (part: PriceRule) => {
		const value = calculate(part, request);
		return typeof value === "number" && value >= 0 ? value : undefined;
	};
	switch (rule.kind) {
		case "number":
			return rule.value;
		case "field":
			return readField(rule, request);
		case "quantity":
			return measure(rule, request);
		case "flagged":
			return rule.paths
				.flatMap((path) => collect(request.input, path))
				.some((text) => flagsIn(String(text)).some((flag) => rule.flags.includes(flag)));
		case "table": {
			const matches = [];
			for (const row of rule.rows) {
				const parts = row.when.map(({ on, equals }) => {
					const value = calculate(on, request);
					return value === undefined ? undefined : value === equals;
				});
				if (parts.includes(false)) continue;
				// A row that might apply could be the right one, so no other row is certain either.
				if (parts.includes(undefined)) return;
				matches.push(row.price);
			}
			return matches.length === 1 && matches[0] ? number(matches[0]) : undefined;
		}
		case "ceil": {
			const value = number(rule.of);
			// Keeps 4.000000001 from binary arithmetic at 4.
			return value === undefined ? undefined : Math.ceil(value - 1e-9);
		}
		case "difference":
		case "quotient": {
			const left = number(rule.left);
			const right = number(rule.right);
			if (left === undefined || right === undefined) return;
			if (rule.kind === "quotient") return right === 0 ? undefined : left / right;
			return left - right;
		}
		default: {
			const values: number[] = [];
			for (const part of rule.of) {
				// A difference may be below zero here, as in `max(0, used - free)`.
				const value = part.kind === "difference" ? calculate(part, request) : number(part);
				if (typeof value !== "number") return;
				values.push(value);
			}
			if (!values.length) return;
			if (rule.kind === "max") return Math.max(...values);
			if (rule.kind === "min") return Math.min(...values);
			return rule.kind === "sum"
				? values.reduce((a, b) => a + b, 0)
				: values.reduce((a, b) => a * b, 1);
		}
	}
}

function readField(
	{ path, others = [], fallback }: Extract<PriceRule, { kind: "field" }>,
	{ input, schema, unset }: Request,
) {
	const stated = [path, ...others].map((names) => valueAt(input, names)).filter((it) => it != null);
	// The same length may be written as 5 and "5".
	if (new Set(stated.map(String)).size > 1) return;
	const property = propertyAt(schema, path);
	const value = stated[0] ?? fallback ?? property?.default;
	if (value !== undefined && isPriced(property, value)) return value;
	if (!stated.length) unset?.push(path);
}

/** Providers use zero and negative numbers for "automatic", and refuse a value outside the limits. */
const isPriced = (property: JsonSchema | undefined, value: Json) =>
	!(typeof value === "number" && value <= 0) && !(property && validate(property, value).length);

const propertyAt = (schema: JsonSchema, path: string[]) =>
	path.reduce<JsonSchema | undefined>(
		(property, name) =>
			property?.properties && Object.hasOwn(property.properties, name)
				? property.properties[name]
				: undefined,
		schema,
	);

/** Every value that a field accepts, or none when they are too many to try or cannot be listed. */
function acceptable(property: JsonSchema | undefined): Json[] {
	if (!property) return [];
	const { type, minimum, maximum, multipleOf: step = 1 } = property;
	const forms = (property.oneOf ?? property.anyOf)?.filter((form) => form.type !== "null");
	let values: Json[] = [];
	if (property.enum) values = property.enum;
	else if (property.const !== undefined) values = [property.const];
	else if (type === "boolean") values = [true, false];
	else if (forms) {
		const lists = forms.map(acceptable);
		if (lists.every((list) => list.length)) values = lists.flat();
	} else if (type === "integer" && minimum !== undefined && maximum !== undefined) {
		const first = Math.ceil(minimum / step);
		const count = Math.floor(maximum / step) - first + 1;
		if (count > 0 && count <= trialLimit)
			values = Array.from({ length: count }, (_, at) => (first + at) * step);
	}
	return values.filter((value) => value !== null && !validate(property, value).length);
}

const withValue = (input: JsonObject, [name = "", ...rest]: string[], value: Json): JsonObject => {
	const inside = Object.hasOwn(input, name) ? input[name] : undefined;
	return {
		...input,
		[name]: rest.length ? withValue(isObject(inside) ? inside : {}, rest, value) : value,
	};
};

const valueAt = (input: JsonObject, path: string[]) =>
	path.reduce<Json | undefined>(
		(value, name) => (isObject(value) && Object.hasOwn(value, name) ? value[name] : undefined),
		input,
	);

function measure(
	{ name, paths, round }: Extract<PriceRule, { kind: "quantity" }>,
	request: Request,
): Json | undefined {
	const entries = paths.flatMap((path) => collect(request.input, path));
	if (name === "count") return entries.length;
	if (name === "present") return entries.length > 0;
	let total = 0;
	for (const entry of entries) {
		const seconds =
			typeof entry === "string" && request.clipSeconds && Object.hasOwn(request.clipSeconds, entry)
				? request.clipSeconds[entry]
				: undefined;
		if (seconds === undefined || !(seconds > 0)) return;
		total += round === "up" ? Math.ceil(seconds) : round === "down" ? Math.floor(seconds) : seconds;
	}
	return total;
}

/** The names of flags such as `--turbo`. Some keyboards turn the two dashes into one long dash. */
const flagsIn = (text: string) =>
	[...text.toLowerCase().matchAll(/(?:--|—)([\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*)/gu)].map(
		([, name = ""]) => name,
	);

/** The set values at a path. Lists on the way are searched entry by entry. */
function collect(value: Json | undefined, path: string[]): Json[] {
	if (value === undefined || value === null || value === "") return [];
	if (Array.isArray(value)) return value.flatMap((item) => collect(item, path));
	const [name, ...rest] = path;
	if (name === undefined) return [value];
	return isObject(value) && Object.hasOwn(value, name) ? collect(value[name], rest) : [];
}
