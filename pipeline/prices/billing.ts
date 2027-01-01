import { estimate } from "../../src/lib/core/estimate";
import { isObject, type Json, type JsonObject } from "../../src/lib/core/json";
import type { Price, PriceRule } from "../../src/lib/core/price";
import type { JsonSchema } from "../../src/lib/core/schema";
import { findOption, leaves, listsOfLengths, mediaPaths, options } from "../schema";
import type { Corrections, PriceReader } from "../source";
import { readFormula } from "./formula";
import { correctionFor, type PriceReading, readReviewed, usedValues } from "./review";
import { acceptsFlags, onlyWith, unlessFlagged, unlessSet } from "./rules";

type Model = { id: string; description?: string; input: JsonSchema; rawInput: Json };

/** Prices that a model list states in the `billing` of each entry, beside the options they are for. */
export const billing = (): PriceReader => async (context) => ({
	notes: [],
	priceOf({ id, input }, draft) {
		// An entry that could not be read, or whose options are not those of the model, says nothing.
		if (!draft?.priceData || JSON.stringify(draft.spec?.input) !== JSON.stringify(input))
			return { state: "unread" };
		const { billing, input: rawInput = null } = draft.priceData;
		const description = draft.spec?.description;
		const note = (text: string, urgent?: true) => [
			{ about: "price" as const, subject: id, text, ...(urgent && { urgent }) },
		];
		if (!isObject(billing)) return { state: "read", notes: note("The catalog gives no price.") };
		const { price, problem, needsReview } = readBilling(
			billing,
			{ id, description, input, rawInput },
			context.corrections,
			context.readAt,
		);
		return { state: "read", price, notes: problem ? note(problem, needsReview) : [] };
	},
});

/** Keys of the price data that hold no rate. */
const words = ["type", "unit", "formula", "parameters", "settlement", "display"];
const types = ["fixed", "tiered", "parameterized", "dynamic"];
/** What a fixed price can be for. A rate for each second also needs a formula. */
const units = ["request", "task", "image", "video", "clip"];
const aboutMoney = /\b(?:credits?|charg\w+|bill\w*|pric\w+|costs?|refund\w*|surcharge)\b/i;

/**
 * Reads a price written as rates with a formula. The rule is left out unless every sentence about
 * the price is understood or was reviewed in the corrections.
 */
export function readBilling(
	billing: JsonObject,
	model: Model,
	corrections: Corrections,
	readAt: string,
): PriceReading {
	const price: Price = { currency: "credits", basis: "exact", text: describe(billing), readAt };
	const clauses = priceClauses(billing, model);
	const reviewed = correctionFor(corrections, model.id);
	const drivers = priceDrivers(model.input);
	const formula = reviewed?.formula ?? mainFormula(billing);
	const terms = { ...corrections.priceTerms, ...reviewed?.terms };
	// A reading holds for these words, rates and options. Other amounts for the same rates may follow.
	const basis = [
		...clauses.filter(({ name }) => !name).map(({ text }) => withoutAmounts(text, billing)),
		...leaves(billing).map(([path, rate]) =>
			typeof rate === "number"
				? path.join(".")
				: `${path.join(".")}=${withoutAmounts(String(rate), billing)}`,
		),
		...drivers.map(({ path }) => path.join(".")),
		...usedValues(formula, terms, model.input),
	];
	return readReviewed(price, { id: model.id, reviewed, basis, what: "price text" }, () => {
		const defaults = reviewed ? {} : understand(clauses, billing, model.input);
		const parameters = asEntries(billing.parameters);
		const { rule, used } = readFormula(formula, {
			schema: model.input,
			rates: { ...parameters, ...billing },
			terms,
			choices: reviewed?.choices ?? {},
			defaults: { ...statedDefaults(parameters), ...defaults },
		});
		checkRates(billing, parameters, used, reviewed?.ignore ?? []);
		const known = reviewed ? rule : guard(rule, drivers, used, clauses);
		const total: Price = {
			...price,
			basis: reviewed?.basis ?? price.basis,
			rule: unlessFlagged(
				known,
				used,
				model.input,
				acceptsFlags(model, corrections),
				reviewed?.unpricedFlags,
			),
		};
		if (typeof billing.default_credits === "number") {
			const usual = estimate(total, { input: {}, schema: withDefaults(model.input, parameters) });
			if (!usual.known || usual.amount !== billing.default_credits)
				throw new Error("The formula does not give the documented default price.");
		}
		return total;
	});
}

/**
 * Writes the name of a rate where a text repeats its amount: a number of credits, or a factor such as in
 * `n * 5` beside a rate of 5 that the text does not name. Any other number may be a limit or a length.
 */
function withoutAmounts(text: string, billing: JsonObject) {
	// Lengths and counts can stand among the rates.
	const rates = leaves(billing).filter(
		([path, rate]) => typeof rate === "number" && rate && /credit|price/.test(path.join(".")),
	);
	const nameOf = ([first = "", second = ""]: string[]) => (first === "parameters" ? second : first);
	const replace = (pattern: RegExp, known: typeof rates) => (from: string) =>
		from.replace(pattern, (amount) => {
			const names = known
				.filter(([, rate]) => rate === Number(amount))
				.map(([path]) => path.join("."));
			return names.length ? `<${names.sort().join("|")}>` : amount;
		});
	const unnamed = rates.filter(([path]) => !text.includes(nameOf(path)));
	const credits = replace(/(?<![\w.])\d+(?:\.\d+)?(?= credits?\b)/g, rates);
	const factors = replace(
		/(?<=\* )\d+(?:\.\d+)?(?![\w.])|(?<![\w.])\d+(?:\.\d+)?(?= \*)/g,
		unnamed,
	);
	return factors(credits(text.replace(listedRates, tableNames)));

	// A formula can spell out a whole table, as in "size_credits[size] (small=2, large=4)".
	// Keep every number unless each entry agrees with the table it names.
	function tableNames(full: string, name: string, option: string, list: string) {
		const table = billing[name];
		if (!isObject(table)) return full;
		const remaining = new Set(Object.keys(table));
		const keys = [];
		for (const item of list.split(", ")) {
			const [, key, amount] = /^(\w+)=(\d+(?:\.\d+)?)$/.exec(item) ?? [];
			if (!key || !remaining.delete(key) || table[key] !== Number(amount)) return full;
			keys.push(`${key}=<${name}.${key}>`);
		}
		return remaining.size ? full : `${name}[${option}] (${keys.join(", ")})`;
	}
}

const listedRates = /\b(\w+_credits)\[(\w+)\] \(([^()]*)\)/g;

const mainFormula = (billing: JsonObject) =>
	typeof billing.credits === "number"
		? "credits"
		: String(billing.formula ?? "").split(";")[0] || "a formula that is not given";

type Clause = { name?: string; text: string };

/** Everything the provider says about a price, including what it says beside an option. */
function priceClauses(billing: JsonObject, model: Model): Clause[] {
	const clauses: Clause[] = [];
	for (const [path, text] of leaves(billing)) {
		const [first = "", ...rest] = path;
		if (typeof text === "number" || first === "type" || first === "unit") continue;
		const name = (first === "parameters" ? rest : path).join(".");
		clauses.push({ name, text: String(text) });
	}
	const seen = new Set<string>();
	const search = (value: Json | undefined) => {
		if (typeof value === "string")
			for (const sentence of value.split(/(?<=[.;])\s+/)) {
				const text = sentence.replace(/\b(?:low(?:er)?-cost|cost-e\w+)\b/gi, "");
				if (aboutMoney.test(text)) seen.add(sentence.trim());
			}
		else if (Array.isArray(value)) value.forEach(search);
		else if (isObject(value)) Object.values(value).forEach(search);
	};
	search(model.description);
	search(model.rawInput);
	return [...clauses, ...[...seen].map((text) => ({ text }))];
}

const value = "`?[\\w.:-]+`?";
const range = "\\d+(?:\\s?[-–]\\s?|\\sto\\s)\\d+";
const plainClauses = [
	`supported(?: values)?: ${value}(?:, (?:and |or )?${value})*`,
	`(?:requested |generated |integer |output |video |image |whole )*(?:seconds|duration|count|integer)(?: in(?: whole)? seconds)?(?:,? (?:from )?${range})?`,
	"output resolution tier",
	"no extra charge",
	"(?:optional )?reference images? are not charged",
	"audio does not change the rate",
	"(?:synchronized )?audio is included in the rate",
	"does not change the (?:credit )?price",
	"(?:the prompt|version) does not change the (?:credit )?price",
	"(?:text-to-image|generation) and (?:image )?editing share the same price",
	"credits per request",
	"each request returns exactly one (?:image|svg|transparent png)",
	"credits are calculated by duration and selected resolution",
].map((pattern) => new RegExp(`^${pattern}$`, "i"));
const defaultClause = new RegExp(
	`^defaults? (?:to|is) (${value})(?: \\((\\d[\\d.]*) credits\\))?$`,
	"i",
);
/** Beside an option that the formula leaves out, any other text could name a price of its own. */
const isFree = /not charged|no extra charge|does not change the/i;
const tierClause = new RegExp(`^output resolution tier: ${value} \\(default\\) or ${value}$`, "i");
const amountClause = /^(\d[\d.]*) credits per (?:image|[\w -]*task(?: \(returns [\w ]+\))?)$/i;

/** Checks that every clause has a known meaning, and returns the defaults that they state. */
function understand(clauses: Clause[], billing: JsonObject, schema: JsonSchema) {
	const { type, unit, credits } = billing;
	if (type !== undefined && !types.includes(String(type)))
		throw new Error(`Not understood: a price of the type "${type}".`);
	if (!units.includes(String(unit)) && (unit !== "second" || typeof credits === "number"))
		throw new Error(`Not understood: a price for each "${unit}".`);
	const defaults: Record<string, Json> = {};
	for (const { name, text } of clauses) {
		const isFormula = name === "formula";
		const parts = text
			.split(/[;.]\s+|[.;]$|,\s+(?=defaults? (?:to|is) )/)
			.map((part) => part.trim())
			.filter(Boolean);
		if (isFormula && typeof billing.credits !== "number") parts.shift();
		for (const part of parts) {
			if (plainClauses.some((pattern) => pattern.test(part))) continue;
			const amount = amountClause.exec(part)?.[1];
			if (amount && Number(amount) === billing.credits) continue;
			if (tierClause.test(part)) continue;
			const found = defaultClause.exec(part);
			const option = name && findOption(schema, [name]);
			if (found?.[1] && option) {
				const text = found[1].replaceAll("`", "");
				const stated = /integer|number/.test(String(option.type)) ? Number(text) : text;
				if (option.default !== undefined && option.default !== stated)
					throw new Error(`The price text and the option disagree on the default of ${name}.`);
				defaults[name] = stated;
				continue;
			}
			// The trailing note of a formula repeats a default together with its price.
			if (found && isFormula && repeatsDefault(found, billing, schema)) continue;
			throw new Error(`Not understood: "${part}".`);
		}
	}
	return defaults;
}

function repeatsDefault(found: RegExpExecArray, billing: JsonObject, schema: JsonSchema) {
	const [, name = "", amount] = found;
	return Object.entries(billing).some(([key, rates]) => {
		const field = /^(\w+)_credits$/.exec(key)?.[1];
		return (
			field !== undefined &&
			isObject(rates) &&
			findOption(schema, [field])?.default === name &&
			rates[name] === Number(amount)
		);
	});
}

/** Refuses a price that leaves one of the provider's own rates unused. */
function checkRates(
	billing: JsonObject,
	parameters: JsonObject,
	used: Set<string>,
	ignored: string[],
) {
	const formula = String(billing.formula ?? "");
	const literals = (formula.match(/(?<![\w.])\d+(?:\.\d+)?/g) ?? []).map(Number);
	const defaults = Object.keys(statedDefaults(parameters)).map((name) => `default_${name}`);
	const checked = [...words, ...defaults, "default_credits", ...used, ...ignored];
	for (const [name, rate] of Object.entries({ ...parameters, ...billing })) {
		if (checked.includes(name)) continue;
		if (name === "output_images" && rate === 1) continue;
		// Some formulas write their one rate as a number.
		if (/^credits_per_(?:unit|second)$/.test(name) && literals.includes(Number(rate))) continue;
		if (leaves(rate).every(([, amount]) => typeof amount !== "number" || amount === 0)) continue;
		throw new Error(`The formula does not use ${name}.`);
	}
}

type Driver = {
	path: string[];
	kind: "clip" | "length" | "shots" | "count";
	option: JsonSchema;
	isRequired: boolean;
};

/** Options that usually change a price: attached clips, how long, in how many shots and how many. */
function priceDrivers(schema: JsonSchema): Driver[] {
	const kinds = ["video", "audio", "unclear"] as const;
	const clips = new Set(kinds.flatMap((kind) => mediaPaths(schema, kind)).map(String));
	const shots = listsOfLengths(schema);
	return options(schema).flatMap(([path, option]): Driver[] => {
		const name = path.join(".");
		const isRequired = schema.required?.includes(name) ?? false;
		if (clips.has(String(path))) return [{ path, kind: "clip", option, isRequired }];
		if (shots.includes(name)) return [{ path, kind: "shots", option, isRequired }];
		if (option.maximum === 1 || option.enum?.length === 1) return [];
		if (/^(?:duration|seconds)$/.test(name)) return [{ path, kind: "length", option, isRequired }];
		const counts = /^(?:n|count|batch_size|num_\w+|max_images)$/.test(name);
		return counts ? [{ path, kind: "count", option, isRequired }] : [];
	});
}

/**
 * Limits a price that is silent about one of its usual drivers. It holds without clips or shots and
 * for one result. An unmentioned length, or a clip that every request needs, leaves no price.
 */
function guard(rule: PriceRule, drivers: Driver[], used: Set<string>, clauses: Clause[]) {
	const silent = drivers.filter(({ path }) => {
		const name = path.join(".");
		return !used.has(name) && !clauses.some((it) => it.name === name && isFree.test(it.text));
	});
	const clips = silent.filter(({ kind }) => kind === "clip" || kind === "shots");
	const needed = clips.find(({ isRequired }) => isRequired);
	if (needed) throw new Error(`The price does not say whether ${needed.path} changes it.`);
	let guarded = unlessSet(
		clips.map(({ path }) => path),
		rule,
	);
	for (const { path, kind, option } of silent) {
		if (kind === "length") throw new Error(`The price does not say whether ${path} changes it.`);
		if (kind === "count") guarded = onlyWith(path, option, 1, guarded);
	}
	return guarded;
}

const asEntries = (value: Json | undefined): JsonObject => (isObject(value) ? value : {});

function statedDefaults(parameters: JsonObject) {
	return Object.fromEntries(
		Object.entries(parameters).flatMap(([name, value]): [string, Json][] => {
			const field = /^default_(\w+)$/.exec(name)?.[1];
			return field ? [[field, value]] : [];
		}),
	);
}

function withDefaults(schema: JsonSchema, parameters: JsonObject): JsonSchema {
	const properties = { ...schema.properties };
	for (const [name, value] of Object.entries(statedDefaults(parameters)))
		if (properties[name]) properties[name] = { ...properties[name], default: value };
	return { ...schema, properties };
}

/** The provider's rates in its own words, for when there is no total. */
function describe(billing: JsonObject) {
	const lines: string[] = [];
	const add = (name: string, text: string) => lines.push(`${name.replaceAll("_", " ")}: ${text}`);
	const table = (rates: Json): string => {
		if (Array.isArray(rates)) return rates.map(table).join(", ");
		if (!isObject(rates)) return String(rates);
		return Object.entries(rates)
			.map(([name, rate]) =>
				isObject(rate) ? `${name} (${table(rate)})` : `${name} ${table(rate)}`,
			)
			.join(", ");
	};
	if (typeof billing.formula === "string") lines.push(billing.formula);
	if (typeof billing.credits === "number") add("credits", `${billing.credits} per ${billing.unit}`);
	for (const [name, rate] of Object.entries(billing))
		if (!words.includes(name) && name !== "credits" && leaves(rate).some(([, value]) => value))
			add(name, table(rate));
	for (const [name, text] of Object.entries(asEntries(billing.parameters))) add(name, table(text));
	for (const key of ["settlement", "display"])
		if (typeof billing[key] === "string") lines.push(billing[key]);
	return lines.join("\n").slice(0, 3_000);
}
