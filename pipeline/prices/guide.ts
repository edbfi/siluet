import { isObject, type Json, type JsonObject } from "../../src/lib/core/json";
import type { Price } from "../../src/lib/core/price";
import type { JsonSchema } from "../../src/lib/core/schema";
import { fingerprint } from "../fingerprint";
import { asObject, type Media, mediaPaths, options } from "../schema";
import type { Corrections, PriceCorrection } from "../source";
import {
	acceptsFlags,
	findOption,
	leaves,
	listsOfLengths,
	readFormula,
	unlessFlagged,
	usedValues,
} from "./formula";
import { otherNames } from "./other-names";

type Row = { key: string; settings: JsonObject; quote: JsonObject };

/** The complete price table of one model, as its guide page holds it. */
export type Guide = {
	region: string;
	/** What a price can depend on, with the values and default of each. */
	settings: Record<string, JsonObject>;
	rows: Row[];
	/** Reference images that cost nothing. */
	freeImages: number;
};

export type Model = { id: string; operation: string; input: JsonSchema };

/**
 * Gets the price tables out of a page, by model ID in lower case. A model that the page knows but has
 * no price for is null.
 */
export function readGuide(html: string, name: string): Map<string, Guide | null> {
	const guides = new Map<string, Guide | null>();
	for (const [id, entry] of Object.entries(readPageData(html, name))) {
		if (entry === null) {
			guides.set(id.toLowerCase(), null);
			continue;
		}
		const { currency, sales_region: region, rows, param_schema, capabilities } = asObject(entry);
		if (currency !== "USD" || typeof region !== "string" || !Array.isArray(rows))
			throw new Error("Its price table has a different layout.");
		const images = asObject(asObject(capabilities).reference_image);
		guides.set(id.toLowerCase(), {
			region,
			settings: Object.fromEntries(
				Object.entries(asObject(param_schema)).map(([setting, about]) => [
					setting,
					asObject(about),
				]),
			),
			rows: rows.map((row) => {
				const { key, params, quote } = asObject(row);
				if (typeof key !== "string" || !isObject(quote))
					throw new Error("Its price table has a different layout.");
				return { key, settings: asObject(params), quote };
			}),
			freeImages: typeof images.free_count === "number" ? images.free_count : 0,
		});
	}
	return guides;
}

/** The page's framework sends its data as text in several scripts. Nothing in the page runs. */
function readPageData(html: string, name: string) {
	const chunks = html.matchAll(
		/<script[^>]*>self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)<\/script>/g,
	);
	const text = [...chunks].map(([, chunk = ""]) => JSON.parse(chunk)).join("");
	const [before, data, ...others] = text.split(`${JSON.stringify(name)}:`);
	if (before === undefined || !data || others.length)
		throw new Error("The page has no price table, or several.");
	let depth = 0;
	for (const { 0: token, index } of data.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]]/g)) {
		if (token === "{" || token === "[") depth++;
		else if (token === "}" || token === "]") depth--;
		if (depth) continue;
		const tables = JSON.parse(data.slice(0, index + token.length));
		if (!isObject(tables)) throw new Error("The page's price tables have a different layout.");
		return tables;
	}
	throw new Error("The page's price table is cut off.");
}

/** Everything a quote may state besides `result_rates`. Anything else could change the price. */
const known: Record<string, "string" | "number"> = {
	model: "string",
	model_name: "string",
	charge_type: "string",
	display_price: "string",
	estimated_price_type: "string",
	price_basis: "string",
	unit: "string",
	unit_price: "number",
	estimated_price: "number",
	max_results: "number",
	input_unit_price: "number",
	input_image_unit_price: "number",
	free_input_image_count: "number",
};
const kinds = ["video", "audio", "unclear"] as const;

/**
 * Turns a price table into a rule. Each setting becomes an option of the model, and a price holds
 * only for exactly the settings of its row. `problem` says why there is no total.
 */
export function guidePrice(
	guide: Guide,
	model: Model,
	corrections: Corrections,
	readAt: string,
): { price: Price; problem?: string; needsReview?: true } {
	const reviewed = corrections.prices?.find(({ models }) => Object.hasOwn(models, model.id));
	const terms: Record<string, string> = {
		operation: `'${model.operation.split(".").at(-1)}'`,
		...corrections.priceTerms,
		...reviewed?.terms,
	};
	const rows = guide.rows.filter(({ settings }) =>
		Object.entries(settings).every(
			([name, value]) => terms[name] !== "operation" || terms.operation === `'${value}'`,
		),
	);
	const price: Price = { currency: "USD", basis: "list", text: describe(guide, rows), readAt };
	// A reading holds for these settings, rows, kinds of rates and options. The amounts may change.
	const basis = [
		...leaves(guide.settings).map(([path, value]) => `${path.join(".")}=${value}`),
		`free images=${guide.freeImages}`,
		...rows.map(({ key, quote }) => {
			const rates = leaves(quote).filter(([, rate]) => typeof rate === "number" && rate !== 0);
			const names = rates.map(([path]) => path.join(".")).sort();
			return `${key}: ${quote.charge_type} ${names.join(" ")}`;
		}),
		...usedValues(
			`${Object.keys(guide.settings).join(" ")} ${reviewed?.formula ?? ""}`,
			terms,
			model.input,
		),
	];
	const print = fingerprint(basis.sort().join("\n"));
	const needsReview = reviewed && reviewed.models[model.id] !== print;
	try {
		if (needsReview)
			throw new Error(`The price table changed since it was reviewed. It is now ${print}.`);
		price.rule = readRows(
			guide,
			rows,
			model.input,
			terms,
			reviewed,
			acceptsFlags(model, corrections),
		);
		return { price };
	} catch (error) {
		const problem = `${(error as Error).message} [${print}]`;
		return { price, problem, ...(needsReview && { needsReview }) };
	}
}

function readRows(
	guide: Guide,
	rows: Row[],
	schema: JsonSchema,
	terms: Record<string, string>,
	{ formula: whole = "table", choices: reviewed }: Partial<PriceCorrection> = {},
	isFlagged = false,
) {
	const charges = new Set(rows.map(({ quote }) => String(quote.charge_type)));
	const [charge = ""] = charges;
	if (charge === "per_token") throw new Error("It is billed by tokens, which are counted later.");
	if (charges.size !== 1 || !["per_request", "per_image", "per_second"].includes(charge))
		throw new Error(`Its way of charging is not known: ${[...charges].join(", ")}.`);

	const others = otherNames(schema);
	/** Options that must be absent, since the table does not say what they do to the price. */
	const unset: string[] = [];
	/** The option that states a setting. Its documented other names count as the same option. */
	const setting = (name: string) => {
		const [path, ...copies] = places(schema, name);
		if (path === undefined) return;
		const guesses = [...(synonyms[name] ?? []), `metadata.${name}`];
		const same = [path, ...(others[path] ?? [])];
		unset.push(...[...copies, ...guesses].filter((other) => !same.includes(other)));
		return path;
	};
	const isPerSecond = charge === "per_second";
	const paysForImages = rows.some(({ quote }) => quote.input_image_unit_price);
	const paysForInput = rows.some(({ quote }) => quote.input_unit_price);
	const images = files(schema, "image", others);
	if (paysForImages && !images.length)
		throw new Error("It charges for images, but no option is known to hold them.");
	const lengths = new Set(rows.map(({ settings }) => settings.duration ?? null));
	const priced = Object.entries(guide.settings).flatMap(([name, { affects }]) =>
		Array.isArray(affects) && affects.includes("pricing") ? [name] : [],
	);
	// A rate can hold only for certain settings. Those always choose the row.
	const conditions = new Set(rows.flatMap(({ quote }) => conditionsOf(quote)));
	const stated = rows.flatMap(({ settings }) => Object.keys(settings));
	const names = new Set([...priced, ...stated, ...conditions]);
	// Every quote has to state some value, also for a setting that the provider says costs nothing.
	for (const name of names) {
		const affects = guide.settings[name]?.affects;
		const isStated = Array.isArray(affects) && affects.length && !affects.includes("pricing");
		const quoted = new Set(rows.map(({ settings }) => JSON.stringify(settings[name])));
		if (isStated && quoted.size === 1) names.delete(name);
	}
	// These multiply or add to a rate, so they do not choose one.
	if (lengths.size <= 1 && rows.every(isPlainRate)) names.delete("duration");
	if (charge === "per_image") names.delete("n");
	if (paysForImages) names.delete("input_image_count");
	for (const name of names) if (/^input_\w+_duration_seconds$/.test(name)) names.delete(name);
	for (const name of conditions) names.add(name);

	for (const kind of kinds) {
		const name = `has_${kind}_input`;
		// A clip can set the length of the result. Only a reviewed term says that it does not.
		const isKnown = !paysForInput && (isPerSecond ? terms[name] : names.has(name));
		const paths = files(schema, kind, others);
		unset.push(...(isKnown ? paths.filter((path) => !isCovered(path, name, terms)) : paths));
	}
	// So can the shots of a video, and the result of an earlier request.
	if (isPerSecond) unset.push(...listsOfLengths(schema));
	if (isPerSecond || paysForInput)
		for (const [path] of options(schema))
			if (/(?:^|_)(?:task|video|interaction)_id$/.test(path.at(-1) ?? ""))
				unset.push(path.join("."));
	const defaults: Record<string, Json> = { n: 1 };
	const choices: Record<string, string[]> = { ...reviewed };
	const chosen: { index: string; values: string[] }[] = [];
	for (const name of names) {
		const usual = guide.settings[name]?.default ?? null;
		const values = rows.map(({ settings }) => asText(name, settings[name] ?? usual));
		const isQuoted = rows.some(({ settings }) => Object.hasOwn(settings, name));
		const path = setting(isOptionName(terms, name) ? (terms[name] ?? name) : name);
		let index = indexOf(name, path, schema, terms, usual, others);
		if (index === undefined) {
			// Neither the quotes nor a request can state it, or it makes no difference.
			const isOpen = !conditions.has(name) && (!isQuoted || isIrrelevant(name, guide, rows, names));
			if (isOpen) continue;
			throw new Error(`No option of the model states ${name}.`);
		}
		const option = path ? findOption(schema, path.split(".")) : undefined;
		if (path && option) {
			const offered = [...(option["x-suggestions"] ?? []), option.default ?? null, ...values];
			choices[path] = [...new Set(offered.filter((value) => typeof value === "string"))];
		}
		if (path && index === path) {
			// A request without the option costs what a quote without it costs.
			if (usual !== null && !isQuoted)
				defaults[path] = option?.type === "string" ? String(usual) : usual;
			if (values.includes("none"))
				index = `(present(${[path, ...(others[path] ?? [])]}) ? ${path} : 'none')`;
		}
		chosen.push({ index: `[${index}]`, values });
	}
	const count = Object.hasOwn(terms, "n") ? "n" : setting("n");
	if (count && charge !== "per_image" && !names.has("n"))
		chosen.push({ index: `[${count}]`, values: rows.map(() => "1") });
	// More results than one, by other names than `n`.
	for (const other of ["max_images", "sampleCount", "batch_size"])
		if (!Object.values(terms).includes(other)) unset.push(...places(schema, other));

	const amounts = rows.map((row) => readRow(guide, row));
	const index = chosen.map((choice) => choice.index).join("");
	const rates = {
		_unit: nest(chosen, amounts, "unit"),
		_image: nest(chosen, amounts, "image"),
		_sizes: Object.fromEntries(ratiosOf(schema).map((ratio) => [ratio, 0])),
	};
	if (rates._unit === undefined)
		throw new Error("No row of its price table states one certain price.");
	let formula = `_unit${index}`;
	if (charge === "per_image" && count) formula = `${count} * ${formula}`;
	if (isPerSecond) {
		const length = setting("duration");
		if (!length) throw new Error("No option of the model states the length.");
		formula = `${length} * ${formula}`;
	}
	if (paysForImages) formula += ` + max(0, len(${images}) - ${guide.freeImages}) * _image${index}`;
	// The same images under two names would count twice.
	if (paysForImages || names.has("input_image_count"))
		for (const [at, path] of images.entries()) {
			const same = images.slice(at + 1).filter((other) => isSame(path, other, others));
			if (same.length) formula += ` + (present(${path}) ? (present(${same}) ? unknown : 0) : 0)`;
		}
	// Some models take a tier or pixels as their size, which could overrule the resolution.
	if (names.has("resolution") && !names.has("size")) {
		choices.size = ratiosOf(schema);
		if (choices.size.length) formula += " + (present(size) ? _sizes[size] : 0)";
		else unset.push("size");
	}
	if (unset.length) formula = `present(${[...new Set(unset)]}) ? unknown : ${formula}`;
	const { rule, used } = readFormula(whole, {
		schema,
		rates: JSON.parse(JSON.stringify(rates)),
		terms: { ...terms, table: formula },
		choices,
		defaults,
		others,
		unlisted: [...unset, ...Object.keys(others)],
	});
	return unlessFlagged(rule, used, schema, isFlagged);
}

/** Common other names of a setting. Unless the model documents one, it leaves no total. */
const synonyms: Record<string, string[]> = {
	duration: ["seconds", "duration_seconds"],
	resolution: ["image_size"],
	size: ["aspect_ratio", "ratio"],
	aspect_ratio: ["ratio", "size"],
};

/** Every option that could state a setting: by its name first, then by its other common names. */
function places(schema: JsonSchema, name: string) {
	const groups = Object.entries(schema.properties ?? {}).filter(([, { items }]) => !items);
	return [name, ...(synonyms[name] ?? [])].flatMap((wanted) =>
		[wanted.split("."), ...groups.map(([group]) => [group, wanted])]
			.filter((path) => findOption(schema, path))
			.map((path) => path.join(".")),
	);
}

/** Whether a term only gives another name for a setting. */
const isOptionName = (terms: Record<string, string>, name: string) =>
	/^[a-z_][\w.]*$/i.test(terms[name] ?? "") && !Object.hasOwn(terms, terms[name] ?? "");

/** The expression that tells which value a setting has in a request. */
function indexOf(
	name: string,
	path: string | undefined,
	schema: JsonSchema,
	terms: Record<string, string>,
	usual: Json,
	others: Record<string, string[]>,
) {
	const term = terms[name];
	if (term !== undefined) {
		if (!isOptionName(terms, name)) return name;
		// A model without the option it is known by can only have the usual value.
		return path ?? `'${asText(name, usual)}'`;
	}
	const [, has, counted] =
		/^(?:has_(image|video|audio)_input|input_(image|video|audio)_count)$/.exec(name) ?? [];
	const kind = (has ?? counted) as "image" | "video" | "audio" | undefined;
	if (!kind) return path;
	const paths = files(schema, kind, others);
	if (!paths.length) return has ? "'false'" : "'0'";
	return has ? `present(${paths})` : `len(${paths})`;
}

/** Every name under which a request can hold files of a kind, listed in the schema or not. */
function files(schema: JsonSchema, kind: Media | "unclear", others: Record<string, string[]>) {
	const paths = mediaPaths(schema, kind).map((path) => path.join("."));
	for (const path of [...paths])
		for (const other of namesFor(path, others))
			if (!paths.some((known) => known === other || known.startsWith(`${other}.`)))
				paths.push(other);
	return paths;
}

/** The documented other names of an option, and of the list that it is in. */
const namesFor = (path: string, others: Record<string, string[]>) =>
	path.split(".").flatMap((_, at, parts) => others[parts.slice(0, at + 1).join(".")] ?? []);

const isSame = (path: string, other: string, others: Record<string, string[]>) =>
	namesFor(path, others).some((name) => other === name || other.startsWith(`${name}.`));

/** Whether a reviewed term for a kind of files names this option. Without a term, all count. */
const isCovered = (path: string, name: string, terms: Record<string, string>) =>
	(terms[name]?.match(/[\w.]+/g) ?? [path]).includes(path);

/** A price for each second and nothing else, which holds for any length. */
const isPlainRate = ({ quote }: Row) =>
	quote.charge_type === "per_second" &&
	(quote.unit ?? "second") === "second" &&
	quote.price_basis === undefined;

/** Whether every value of a setting costs the same, whatever the others are. */
function isIrrelevant(name: string, { settings }: Guide, rows: Row[], names: Set<string>) {
	const { type, values } = settings[name] ?? {};
	const all = Array.isArray(values) ? values : type === "boolean" ? [true, false] : [];
	const rest = [...names].filter((other) => other !== name);
	const groups = Map.groupBy(rows, (row) =>
		JSON.stringify(rest.map((other) => row.settings[other] ?? null)),
	);
	return (
		all.length > 0 &&
		[...groups.values()].every(
			(group) =>
				all.every((value) => group.some((row) => row.settings[name] === value)) &&
				new Set(group.map(({ quote }) => JSON.stringify(quote))).size === 1,
		)
	);
}

/** The amounts of a row, or nothing when it says more than its settings or does not add up. */
function readRow({ settings, freeImages }: Guide, row: Row) {
	const { key, settings: own, quote } = row;
	const number = (value: Json | undefined) => (typeof value === "number" ? value : 0);
	const unit = number(quote.unit_price);
	const image = number(quote.input_image_unit_price);
	const isWhole =
		(key === "default" ||
			key.split("|").every((part) => Object.hasOwn(own, part.split("=")[0] ?? ""))) &&
		(quote.free_input_image_count ?? freeImages) === freeImages &&
		Object.entries(quote).every(
			([name, value]) =>
				name === "result_rates" || (Object.hasOwn(known, name) && known[name] === typeof value),
		) &&
		hasOneResultRate(row, settings) &&
		quote.estimated_price_type === "normal";
	const length = Number(asText("duration", own.duration ?? settings.duration?.default ?? 1));
	const paid = Math.max(0, number(own.input_image_count) - freeImages);
	const sum = unit * (quote.charge_type === "per_second" ? length : 1) + paid * image;
	const isRight = unit > 0 && Math.abs(sum - number(quote.estimated_price)) < 2e-6;
	return isWhole && isRight ? { unit, image } : undefined;
}

const conditionsOf = (quote: JsonObject) =>
	Object.values(asObject(quote.result_rates)).flatMap((rate) =>
		Object.keys(asObject(asObject(rate).conditions)),
	);

/** Some results may have a rate of their own, and a request cannot tell which it will return. */
function hasOneResultRate({ settings: own, quote }: Row, settings: Guide["settings"]) {
	if (quote.result_rates === undefined) return true;
	const [rate, ...others] = Object.values(asObject(quote.result_rates));
	const { unit_price, conditions = {}, ...unknown } = asObject(rate);
	return (
		!others.length &&
		!Object.keys(unknown).length &&
		unit_price === quote.unit_price &&
		isObject(conditions) &&
		Object.entries(conditions).every(
			([name, value]) => (own[name] ?? settings[name]?.default) === value,
		)
	);
}

/** A table inside a table for each setting. Rows with the same settings must have the same amounts. */
function nest(
	chosen: { values: string[] }[],
	amounts: ({ unit: number; image: number } | undefined)[],
	part: "unit" | "image",
): Json | undefined {
	const build = (rows: number[], depth: number): Json | undefined => {
		const values = chosen[depth]?.values;
		if (!values) {
			const [first, ...others] = rows.map((row) => amounts[row]);
			const isCertain = others.every(
				(amount) => amount?.unit === first?.unit && amount?.image === first?.image,
			);
			return isCertain ? first?.[part] : undefined;
		}
		const groups = Map.groupBy(rows, (row) => values[row] ?? "");
		const inner = [...groups].flatMap(([value, group]) => {
			const table = build(group, depth + 1);
			return table === undefined ? [] : [[value, table]];
		});
		return inner.length ? Object.fromEntries(inner) : undefined;
	};
	return build([...amounts.keys()], 0);
}

const asText = (name: string, value: Json) =>
	value === null ? "none" : name === "duration" ? String(value).replace(/s$/, "") : String(value);

function ratiosOf(schema: JsonSchema) {
	const size = findOption(schema, ["size"]);
	const values = [...(size?.enum ?? []), ...(size?.["x-suggestions"] ?? [])].map(String);
	return values.filter((value) => /^(?:\d+:\d+|auto)$/.test(value));
}

const units: Record<string, string> = {
	per_request: "request",
	per_image: "image",
	per_second: "second",
};

/** The provider's rates in its own numbers. */
function describe({ region, freeImages }: Guide, rows: Row[]) {
	const lines = rows.map(({ key, quote }) => {
		const unit = units[String(quote.charge_type)];
		const tokens = Object.entries(asObject(quote.image_token_prices)).map(
			([name, rate]) => `$${rate} per 1M ${name.replaceAll("_", " ")} tokens`,
		);
		// The page's framework writes a leading dollar sign twice.
		const own = String(quote.display_price).replace("$$", "$");
		const parts = unit ? [`$${quote.unit_price} per ${unit}`] : tokens.length ? tokens : [own];
		if (quote.input_image_unit_price)
			parts.push(
				`$${quote.input_image_unit_price} per reference image${freeImages ? ` after ${freeImages}` : ""}`,
			);
		if (quote.input_unit_price) parts.push(`$${quote.input_unit_price} per second of input`);
		const settings = key === "default" ? "" : key.replaceAll("=", " ").replaceAll("|", ", ");
		return `${settings ? `${settings}: ` : ""}${parts.join(", ")}`;
	});
	return [`List prices for region ${region}:`, ...lines].join("\n").slice(0, 3_000);
}

/** Whether an ID with several operations has prices for each of them. */
export const dependsOnOperation = ({ settings }: Guide, { priceTerms = {} }: Corrections) =>
	Object.keys(settings).some((name) => priceTerms[name] === "operation");

/** Whether the table has the same amounts as a quote, or no row for the quote's settings. */
export function agrees({ rows }: Guide, quoted: JsonObject, quote: JsonObject) {
	const same = rows.filter(({ settings }) =>
		Object.entries(quoted).every(
			([name, value]) => asText(name, settings[name] ?? null) === asText(name, value),
		),
	);
	return (
		!same.length ||
		same.some((row) =>
			["charge_type", "unit_price", "estimated_price"].every(
				(name) => row.quote[name] === quote[name],
			),
		)
	);
}
