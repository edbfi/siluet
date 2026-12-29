import { isObject, type Json, type JsonObject } from "../../src/lib/core/json";
import type { PriceRule } from "../../src/lib/core/price";
import type { JsonSchema } from "../../src/lib/core/schema";
import type { Corrections } from "../source";

/** What the names in a formula stand for. */
export type Names = {
	schema: JsonSchema;
	/** Rates and rate tables from the provider's price data. */
	rates: JsonObject;
	/** Expressions for names that the formula uses without defining them as data. */
	terms: Record<string, string>;
	/** Values to expect in a field whose schema lists none. */
	choices: Record<string, string[]>;
	/** Documented defaults for fields whose schema gives none. */
	defaults: Record<string, Json>;
	/** More names that the provider accepts for a field. The schema need not list them. */
	others?: Record<string, string[]>;
	/** Names that the schema does not list, for use in `len` and `present` only. */
	unlisted?: string[];
};

export type Condition = { on: PriceRule; equals: Json };
/**
 * A partly worked out value. Texts and tables exist only while the formula is read, so the finished
 * rule holds nothing but numbers.
 */
type Value =
	| { is: "rule"; rule: PriceRule }
	| { is: "text"; text: string }
	| { is: "rates"; rates: JsonObject }
	| { is: "cases"; cases: { when: Condition; value: Value }[] }
	| { is: "unknown" };

/**
 * Turns a formula into a price rule. It understands arithmetic, comparisons, `a ? b : c`, table
 * lookups and the functions below. Anything else throws, and nothing is run as code.
 *
 * `len(a, b)` counts entries, `present(a, b)` tells whether any is set, and `seconds(a, b)` adds up
 * clip lengths, with `seconds_up` and `seconds_down` rounding each clip first. `unknown` gives no price.
 */
export function readFormula(source: string, names: Names): { rule: PriceRule; used: Set<string> } {
	const used = new Set<string>();
	const rule = toRule(new Reader(source, names, used).read());
	return { rule, used };
}

const tokenPattern = /\s*(\d+(?:\.\d+)?|[A-Za-z_][\w.]*|'[^']*'|==|[-+*/()[\],?:])/y;

class Reader {
	#tokens: string[] = [];
	#at = 0;
	#names: Names;
	#used: Set<string>;
	#open: string[];

	constructor(source: string, names: Names, used: Set<string>, open: string[] = []) {
		this.#names = names;
		this.#used = used;
		this.#open = open;
		tokenPattern.lastIndex = 0;
		const text = source.trim();
		while (tokenPattern.lastIndex < text.length) {
			const at = tokenPattern.lastIndex;
			const token = tokenPattern.exec(text)?.[1];
			if (token === undefined) throw new Error(`cannot read "${text.slice(at, at + 30)}"`);
			this.#tokens.push(token);
		}
	}

	read(): Value {
		const value = this.#choice();
		if (this.#at < this.#tokens.length) throw new Error(`does not expect "${this.#peek()}"`);
		return value;
	}

	#peek() {
		return this.#tokens[this.#at];
	}

	#take(expected?: string) {
		const token = this.#tokens[this.#at++];
		if (token === undefined || (expected && token !== expected))
			throw new Error(
				`expects ${expected ? `"${expected}"` : "more"} after "${this.#tokens[this.#at - 2] ?? ""}"`,
			);
		return token;
	}

	#choice(): Value {
		const left = this.#sum();
		let test: Json | undefined;
		if (this.#peek() === "==") {
			this.#take();
			const right = this.#sum();
			if (right.is === "text") test = right.text;
			else if (right.is === "rule" && right.rule.kind === "number") test = right.rule.value;
			else throw new Error("can only compare with a fixed value");
		}
		if (this.#peek() !== "?") {
			if (test !== undefined) throw new Error("uses a comparison as a number");
			return left;
		}
		this.#take("?");
		const yes = this.#choice();
		this.#take(":");
		const no = this.#choice();
		if (left.is !== "rule") throw new Error("chooses by something other than an option");
		return {
			is: "cases",
			cases: this.#domain(left.rule).map((equals) => {
				const when = { on: left.rule, equals };
				return { when, value: settle(equals === (test ?? true) ? yes : no, when) };
			}),
		};
	}

	/** Every value an option can have. A rule cannot say "anything else". */
	#domain(rule: PriceRule): Json[] {
		if (rule.kind === "quantity" && rule.name === "present") return [true, false];
		if (rule.kind === "field") {
			const name = rule.path.join(".");
			const property = findOption(this.#names.schema, rule.path);
			if (property?.type === "boolean") return [true, false];
			const values = property?.enum ?? this.#names.choices[name];
			if (values?.length) return values;
			throw new Error(`does not know every value of ${name}`);
		}
		throw new Error("chooses by something other than an option");
	}

	#sum(): Value {
		let left = this.#product();
		for (let sign = this.#peek(); sign === "+" || sign === "-"; sign = this.#peek()) {
			this.#take();
			const right = this.#product();
			left = {
				is: "rule",
				rule:
					sign === "+"
						? { kind: "sum", of: [toRule(left), toRule(right)] }
						: { kind: "difference", left: toRule(left), right: toRule(right) },
			};
		}
		return left;
	}

	#product(): Value {
		let left = this.#lookup();
		for (let sign = this.#peek(); sign === "*" || sign === "/"; sign = this.#peek()) {
			this.#take();
			const right = this.#lookup();
			left = {
				is: "rule",
				rule:
					sign === "*"
						? { kind: "product", of: [toRule(left), toRule(right)] }
						: { kind: "quotient", left: toRule(left), right: toRule(right) },
			};
		}
		return left;
	}

	#lookup(): Value {
		let value = this.#single();
		while (this.#peek() === "[") {
			this.#take("[");
			const key = this.#choice();
			this.#take("]");
			value = this.#select(value, key);
		}
		return value;
	}

	#select(table: Value, key: Value): Value {
		if (key.is === "unknown" || table.is === "unknown") return { is: "unknown" };
		if (table.is === "cases")
			return {
				is: "cases",
				cases: table.cases.map(({ when, value }) => ({ when, value: this.#select(value, key) })),
			};
		// Some tables hold one price where the rest of the options no longer matter.
		if (table.is === "rule" && table.rule.kind === "number") return table;
		if (table.is !== "rates") throw new Error("looks up a value in something that is not a table");
		const { rates } = table;
		if (key.is === "text")
			return Object.hasOwn(rates, key.text) ? asValue(rates[key.text]) : { is: "unknown" };
		if (key.is === "cases")
			return {
				is: "cases",
				cases: key.cases.map(({ when, value }) => ({ when, value: this.#select(table, value) })),
			};
		if (key.is !== "rule") throw new Error("looks up a price by a table");
		const { rule } = key;
		if (rule.kind === "number")
			return this.#select(table, { is: "text", text: String(rule.value) });
		const property = rule.kind === "field" ? findOption(this.#names.schema, rule.path) : undefined;
		const isNumber =
			property?.type === "integer" ||
			property?.type === "number" ||
			(rule.kind === "quantity" && rule.name === "count");
		if (rule.kind !== "field" && !(rule.kind === "quantity" && rule.name !== "seconds"))
			throw new Error("looks up a price by a calculated number");
		const values: Json[] = isNumber ? Object.keys(rates).map(Number) : this.#domain(rule);
		return {
			is: "cases",
			cases: values.flatMap((equals) => {
				// The table and the option may write the same value as 4K and 4k.
				const name = Object.keys(rates).find(
					(rate) => rate.toLowerCase() === String(equals).toLowerCase(),
				);
				return name === undefined
					? []
					: [{ when: { on: rule, equals }, value: asValue(rates[name]) }];
			}),
		};
	}

	#single(): Value {
		const token = this.#take();
		if (token === "(") {
			const value = this.#choice();
			this.#take(")");
			return value;
		}
		if (/^\d/.test(token)) return { is: "rule", rule: { kind: "number", value: Number(token) } };
		if (token.startsWith("'")) return { is: "text", text: token.slice(1, -1) };
		if (!/^[A-Za-z_]/.test(token)) throw new Error(`does not expect "${token}"`);
		if (token === "unknown") return { is: "unknown" };
		return this.#peek() === "(" ? this.#call(token) : this.#name(token);
	}

	#call(name: string): Value {
		this.#take("(");
		const quantities = {
			len: { name: "count" },
			present: { name: "present" },
			seconds: { name: "seconds" },
			seconds_up: { name: "seconds", round: "up" },
			seconds_down: { name: "seconds", round: "down" },
		} as const;
		if (Object.hasOwn(quantities, name)) {
			const paths: string[][] = [];
			do {
				if (paths.length) this.#take(",");
				const field = this.#take();
				const { schema, unlisted } = this.#names;
				if (!findOption(schema, field.split(".")) && !unlisted?.includes(field))
					throw new Error(`names ${field}, which is not an option`);
				this.#used.add(field);
				paths.push(field.split("."));
			} while (this.#peek() === ",");
			this.#take(")");
			return {
				is: "rule",
				rule: { kind: "quantity", ...quantities[name as keyof typeof quantities], paths },
			};
		}
		const values = [toRule(this.#choice())];
		while (this.#peek() === ",") {
			this.#take();
			values.push(toRule(this.#choice()));
		}
		this.#take(")");
		if (name === "max" || name === "min") return { is: "rule", rule: { kind: name, of: values } };
		if (name === "ceil" && values.length === 1 && values[0])
			return { is: "rule", rule: { kind: "ceil", of: values[0] } };
		throw new Error(`uses the unknown function ${name}`);
	}

	#name(name: string): Value {
		const { terms, schema, rates, defaults } = this.#names;
		const others = this.#names.others?.[name]?.map((other) => other.split("."));
		if (Object.hasOwn(terms, name) && !this.#open.includes(name))
			return new Reader(terms[name] ?? "", this.#names, this.#used, [...this.#open, name]).read();
		if (findOption(schema, name.split("."))) {
			this.#used.add(name);
			const fallback = defaults[name];
			return {
				is: "rule",
				rule: {
					kind: "field",
					path: name.split("."),
					...(others?.length ? { others } : {}),
					...(fallback === undefined ? {} : { fallback }),
				},
			};
		}
		if (Object.hasOwn(rates, name)) {
			this.#used.add(name);
			return asValue(rates[name]);
		}
		throw new Error(`does not explain ${name}`);
	}
}

/** Drops the cases of a value that cannot occur once a condition is known to hold. */
function settle(value: Value, known: Condition): Value {
	if (value.is !== "cases") return value;
	const [on, equals] = [JSON.stringify(known.on), known.equals];
	const isKnown = value.cases.every(({ when }) => JSON.stringify(when.on) === on);
	if (!isKnown)
		return {
			is: "cases",
			cases: value.cases.map((entry) => ({ ...entry, value: settle(entry.value, known) })),
		};
	const match = value.cases.find(({ when }) => when.equals === equals);
	return match ? settle(match.value, known) : { is: "unknown" };
}

function asValue(rate: Json | undefined): Value {
	if (typeof rate === "number") return { is: "rule", rule: { kind: "number", value: rate } };
	if (isObject(rate)) return { is: "rates", rates: rate };
	throw new Error("has a rate that is not a number");
}

function toRule(value: Value): PriceRule {
	if (value.is === "rule") return value.rule;
	if (value.is === "unknown") return { kind: "table", rows: [] };
	if (value.is !== "cases") throw new Error("does not select one price from its table");
	return {
		kind: "table",
		rows: value.cases.flatMap(({ when, value: price }) =>
			price.is === "unknown" ? [] : [{ when: [when], price: toRule(price) }],
		),
	};
}

/** A rule that gives no price once any of these options is set. */
export function unlessSet(paths: string[][], price: PriceRule): PriceRule {
	if (!paths.length) return price;
	const on: PriceRule = { kind: "quantity", name: "present", paths };
	return { kind: "table", rows: [{ when: [{ on, equals: false }], price }] };
}

/** A rule that gives no price once an option is set to anything but this value. */
export function onlyWith(
	path: string[],
	option: JsonSchema,
	value: Json,
	price: PriceRule,
): PriceRule {
	const isValue = { on: { kind: "field", path } as PriceRule, equals: value };
	const given: PriceRule = { kind: "table", rows: [{ when: [isValue], price }] };
	if (option.default !== undefined) return given;
	const on: PriceRule = { kind: "quantity", name: "present", paths: [path] };
	return {
		kind: "table",
		rows: [
			{ when: [{ on, equals: false }], price },
			{ when: [{ on, equals: true }], price: given },
		],
	};
}

/** Whether the prompt of a model can hold flags, by its description or a reviewed statement. */
export const acceptsFlags = (
	{ id, operation, input }: { id: string; operation?: string; input: JsonSchema },
	{ promptFlags = {} }: Corrections,
) =>
	[id, operation ?? ""].some((name) => Object.hasOwn(promptFlags, name)) ||
	/\bflags?\b/i.test(findOption(input, ["prompt"])?.description ?? "");

/** Flags that make a request run several times. */
const repeats = ["repeat", "r"];

/**
 * A flag in the prompt, such as `--turbo`, can choose a speed with a price of its own or repeat the
 * work. The price holds only without such a flag. A speed that the request states overrules a flag only
 * where the provider says so.
 */
export function unlessFlagged(
	price: PriceRule,
	used: Set<string>,
	schema: JsonSchema,
	isFlagged: boolean,
): PriceRule {
	if (!isFlagged) return price;
	const { enum: listed = [], "x-suggestions": suggested = [] } = used.has("speed")
		? (findOption(schema, ["speed"]) ?? {})
		: {};
	const speeds = [...listed, ...suggested].map((value) => String(value).toLowerCase());
	const without = (flags: string[]) => ({
		on: { kind: "flagged", paths: [["prompt"]], flags: [...new Set(flags)] } as PriceRule,
		equals: false,
	});
	const all = { when: [without([...speeds, ...repeats])], price };
	const { description = "" } = findOption(schema, ["prompt"]) ?? {};
	if (!speeds.length || !/\bfields? takes? precedence\b/i.test(description))
		return { kind: "table", rows: [all] };
	const states = (equals: boolean) => ({
		on: { kind: "quantity", name: "present", paths: [["speed"]] } as PriceRule,
		equals,
	});
	return {
		kind: "table",
		rows: [
			{ when: [states(true), without(repeats)], price },
			{ when: [states(false), ...all.when], price },
		],
	};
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

/** What can be chosen for the options that a formula names, and for two that rarely come free. */
export function usedValues(formula: string, terms: Record<string, string>, schema: JsonSchema) {
	const namesIn = (text: string) => text.match(/[A-Za-z_][\w.]*/g) ?? [];
	const names = new Set(["resolution", "quality", ...namesIn(formula)]);
	// The loop also visits the names that it adds.
	for (const name of names)
		if (Object.hasOwn(terms, name))
			for (const inner of namesIn(terms[name] ?? "")) names.add(inner);
	return [...names].flatMap((name) =>
		leaves(findOption(schema, name.split(".")) as Json | undefined)
			.filter(([path]) => !path.some((key) => /^(?:title|description|examples)$/.test(key)))
			.map(([path, value]) => `${[name, ...path].join(".")}=${value}`),
	);
}
