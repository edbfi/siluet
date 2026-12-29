import type { Json } from "../../src/lib/core/json";
import type { Price, PriceRule } from "../../src/lib/core/price";
import type { JsonSchema } from "../../src/lib/core/schema";
import { fingerprint } from "../fingerprint";
import { findAll, type HtmlNode, parseHtml } from "../formats/html";
import type { Corrections, PriceReader } from "../source";
import { acceptsFlags, type Condition, onlyWith, unlessFlagged, usedValues } from "./formula";

/** One public page with the price tiers of every model, which is also a list of the models on offer. */
export const tierPage =
	({ url }: { url: string }): PriceReader =>
	async ({ get, corrections, readAt }) => {
		const tiers = readTiers(await get(url));
		return {
			notes: [],
			listing: new Set(tiers.keys()),
			priceOf(spec) {
				const found = tiers.get(spec.id);
				const note = (text: string, urgent?: true) => [
					{ about: "price" as const, subject: spec.id, text, ...(urgent && { urgent }) },
				];
				// The page says nothing about the model, which is not the same as having no price.
				if (!found) return { state: "read", notes: note("The price page does not list it.") };
				if (found instanceof Error) return { state: "unread", notes: note(found.message, true) };
				const { price, problem, needsReview } = tierPrice(found, spec, corrections, readAt);
				return { state: "read", price, notes: problem ? note(problem, needsReview) : [] };
			},
		};
	};

/** The price tiers of one model, as the provider's price page shows them. */
export type Tiers = {
	/** What the page says about how the model is billed, a sentence each. */
	text: string[];
	/** A model without tiers has one row without labels. */
	rows: Row[];
};

type Row = {
	labels: string[];
	unit: string;
	/** What an account pays, and the price before any discount. */
	price: string;
	standard: string;
	addOns: string[];
};

const columns = ["Tier", "Unit", "Standard price", "Our price", "Discount", "Add-on"];
const headings = /^(?:how it is billed|billing conversion examples:)$/i;

/**
 * Gets the tiers out of a price page, by model ID, or what is wrong with those of one model. Throws when
 * the page itself has a different layout.
 */
export function readTiers(html: string): Map<string, Tiers | Error> {
	const page = parseHtml(html);
	const found = new Map<string, Tiers | Error>();
	for (const table of findAll(page, ({ tag }) => tag === "table")) {
		const models = findAll(table, ({ attributes }) => attributes["data-model"] !== undefined);
		const names = namesOf(table);
		for (const model of models) {
			const id = model.attributes["data-model"] ?? "";
			if (!id || found.has(id))
				throw new Error("The price page names a model twice or not at all.");
			try {
				found.set(id, readModel(id, model, names));
			} catch (error) {
				found.set(id, error as Error);
			}
		}
	}
	const counts = findAll(page, ({ tag }) => tag === "h2").map((heading) =>
		Number(/ models (\d+)$/.exec(linesOf(heading).join(" "))?.[1] ?? 0),
	);
	const stated = counts.reduce((sum, count) => sum + count, 0);
	if (!found.size || stated !== found.size)
		throw new Error(`The price page counts ${stated} models, but ${found.size} could be read.`);
	const [first] = found.values();
	if (first instanceof Error && [...found.values()].every((it) => it instanceof Error)) throw first;
	return found;
}

function readModel(id: string, model: HtmlNode, names: string[]): Tiers {
	const different = new Error(`The price page has a different layout for ${id}.`);
	const [head, details, ...others] = findAll(model, isRow);
	if (!head || others.length) throw different;
	const cell = (name: string) => linesOf(cellsOf(head)[names.indexOf(name)]);
	const [price = "", unit = "", ...more] = cell("Our price");
	const [standard = ""] = cell("Standard price");
	if (![price, standard].every((text) => /^(?:\$\d|Free$)/.test(text))) throw different;

	const [table, ...otherTables] = details ? findAll(details, ({ tag }) => tag === "table") : [];
	const rows = table ? readRows(table, different) : [];
	// The first cell sums up the tiers, such as "From 480P · 3 prices".
	const summary = /^From .+?(?: · (\d+) prices)?$/m.exec(linesOf(cellsOf(head)[0]).join("\n"));
	const isWhole = table ? rows.length === Number(summary?.[1] ?? 1) : !summary;
	if (otherTables.length || !isWhole) throw different;
	if (!table) {
		if (!unit.startsWith("/")) throw different;
		const isEstimate = more.includes(estimated);
		const words = isEstimate ? `${price} ${estimated}` : price;
		rows.push({ labels: [], unit, price: words, standard, addOns: [] });
	}
	const said = new Map<string, string>();
	// What stands beside the price is a promotion.
	const beside = more.filter((line) => !/^(?:\$|\/|Free$|Est\.$)/.test(line));
	// The page repeats parts of its text as lists.
	for (const sentence of [
		...linesOf(details).flatMap((line) => line.split(/(?<=\.)\s+/)),
		...beside,
	])
		if (!headings.test(sentence) && !said.has(plain(sentence))) said.set(plain(sentence), sentence);
	return { text: [...said.values()], rows };
}

function readRows(table: HtmlNode, different: Error): Row[] {
	const names = namesOf(table);
	// Another column could hold a charge of its own.
	if (names.join() !== columns.join()) throw different;
	const [, ...rows] = findAll(table, isRow);
	return rows.map((row) => {
		const cells = cellsOf(row).map(linesOf);
		const [labels = [], unit = [], standard = [], price = [], , addOns = []] = cells;
		if (cells.length !== columns.length || !labels.length || !unit.length || !price.length)
			throw different;
		return {
			labels,
			unit: unit.join(" "),
			price: price.join(" "),
			standard: standard.join(" "),
			addOns: addOns.filter((text) => text !== "—"),
		};
	});
}

const isRow = ({ tag }: HtmlNode) => tag === "tr";
const cellsOf = (row: HtmlNode) => findAll(row, ({ tag }) => tag === "td" || tag === "th");
const namesOf = (table: HtmlNode) =>
	// Tables further inside have headings of their own.
	table.children.flatMap((head) =>
		typeof head !== "string" && head.tag === "thead"
			? cellsOf(head).map((cell) => linesOf(cell).join(" "))
			: [],
	);

/** The texts of the elements in an element, without tables and what only decorates the page. */
function linesOf(node: HtmlNode | undefined): string[] {
	const text = (part: HtmlNode | string): string => {
		if (typeof part === "string") return part;
		if (part.tag === "table" || part.attributes["aria-hidden"] === "true") return "";
		return `\n${part.children.map(text).join("")}\n`;
	};
	return (node ? text(node) : "")
		.split("\n")
		.map((line) => line.replace(/\s+/g, " ").trim())
		.filter(Boolean);
}

const plain = (sentence: string) =>
	sentence
		.toLowerCase()
		.replace(/^billing formula: |\.$/g, "")
		.replaceAll("×", "x");

/** Turns the tiers of a model into a rule. `problem` says why there is no total. */
export function tierPrice(
	tiers: Tiers,
	model: { id: string; input: JsonSchema },
	corrections: Corrections,
	readAt: string,
): { price: Price; problem?: string; needsReview?: true } {
	const price: Price = { currency: "USD", basis: "list", text: describe(tiers), readAt };
	const reviewed = corrections.prices?.find(({ models }) => Object.hasOwn(models, model.id));
	// A reading holds for these words, tiers and options. The amounts may change and a sale may end.
	const basis = [
		...tiers.text.filter((sentence) => !sale.test(plain(sentence))),
		...tiers.rows.map(({ labels, unit, addOns }) => [...labels, unit, ...addOns].join(" ")),
	].map((text) => text.replace(/\$[\d.]+/g, "$"));
	const values = usedValues("duration size", {}, model.input);
	const print = fingerprint([...basis, ...values].sort().join("\n"));
	const needsReview = reviewed && reviewed.models[model.id] !== print;
	try {
		if (needsReview)
			throw new Error(`The price text changed since it was reviewed. It is now ${print}.`);
		if (reviewed && reviewed.formula !== "unknown")
			throw new Error("A correction can only state that the price is unknown.");
		if (reviewed) throw new Error(reviewed.note);
		const rule = readRule(tiers, model.input);
		price.rule = unlessFlagged(rule, new Set(), model.input, acceptsFlags(model, corrections));
		return { price };
	} catch (error) {
		const problem = `${(error as Error).message} [${print}]`;
		return { price, problem, ...(needsReview && { needsReview }) };
	}
}

/** The provider's rates in its own words. */
const describe = ({ text, rows }: Tiers) =>
	[
		...rows.map(({ labels, unit, price, addOns }) => {
			const [amount = "", ...marks] = price.split(" ");
			const rate = [amount, unit, ...marks, ...addOns].join(" ");
			return labels.length ? `${labels.join(", ")}: ${rate}` : rate;
		}),
		...text,
	]
		.join("\n")
		.slice(0, 3_000);

const estimated = "Est.";
/** Tier names of a model whose tiers do not depend on an option. */
const plainTiers = ["Per image", "Per second"];
const sale = /^.+ price, ends [a-z]+ \d+$/;
/** Options that only steer what the result shows, or that hold a single image. */
const harmless = new Set([
	...["prompt", "negative_prompt", "prompt_expansion_enable", "seed", "image", "end_image"],
	...["aspect_ratio", "cfg_scale", "safety_tolerance", "moderation", "movement_amplitude"],
	...["chaos", "raw", "style", "style_weight", "stylize", "tile", "weird"],
]);

type Rate = { labels: string[]; amount: number; clip: number; image: number; freeImages: number };

function readRule({ text, rows }: Tiers, schema: JsonSchema): PriceRule {
	const rates = rows.map(readRate);
	for (const key of ["clip", "image"] as const)
		if (rates.some((rate) => rate[key]) && !rates.every((rate) => rate[key]))
			throw new Error("Only some of its tiers state what input costs.");
	const units = new Set(rows.map(({ unit }) => unit));
	const isPerSecond = units.has("/s");
	if (units.size !== 1 || !(isPerSecond || units.has("/image")))
		throw new Error(`Not understood: a price ${[...units].join(" and ")}.`);
	if (isPerSecond && !schema.properties?.duration)
		throw new Error("No option of the model states the length.");
	const { clipLimit, assumed } = understand(text, rows, rates, isPerSecond);
	const tiers = readLabels(rates, schema);

	const paysForImages = rates.some(({ image }) => image);
	const paysForClips = rates.some(({ clip }) => clip) && !assumed.has("no input video");
	const images = paysForImages ? pathsOf(schema, imageName) : [];
	const clips = paysForClips ? pathsOf(schema, /(?:^|_)videos?$/) : [];
	if (paysForImages && !images.length)
		throw new Error("It charges for images, but no option is known to hold them.");
	if (paysForClips && !clips.length)
		throw new Error("It charges for input video, but no option is known to hold it.");
	const counted = isPerSecond ? "duration" : "n";
	// The page does not say whether input images are charged again for each result.
	const isCounted = isPerSecond || (!paysForImages && !!schema.properties?.n);
	const understood = [...tiers.options, ...images.flat(), ...clips.flat()];
	if (isCounted) understood.push(counted);
	const isFlat = !isPerSecond && !rows[0]?.labels.length;
	const { conditions, only } = limitOthers(schema, understood, assumed, isFlat);
	// The page does not say whether its limit is for each clip or for all of them.
	if (clips.length && clipLimit) conditions.push(atMost(1, clips));

	const number = (value: number): PriceRule => ({ kind: "number", value });
	const times = (of: PriceRule, rate: number): PriceRule => ({
		kind: "product",
		of: [of, number(rate)],
	});
	const total = ({ amount, clip, image, freeImages }: Rate): PriceRule => {
		const parts = [isCounted ? times({ kind: "field", path: [counted] }, amount) : number(amount)];
		if (clips.length) {
			const seconds: PriceRule = { kind: "quantity", name: "seconds", paths: clips };
			parts.push(
				times(clipLimit ? { kind: "min", of: [seconds, number(clipLimit)] } : seconds, clip),
			);
		}
		if (images.length) {
			const left: PriceRule = { kind: "quantity", name: "count", paths: images };
			const paid: PriceRule = { kind: "difference", left, right: number(freeImages) };
			parts.push(times({ kind: "max", of: [number(0), paid] }, image));
		}
		return { kind: "sum", of: parts };
	};
	const table: PriceRule = {
		kind: "table",
		rows: tiers.rows.map(({ when, rate }) => ({
			when: [...conditions, ...when],
			price: total(rate),
		})),
	};
	return only.reduce<PriceRule>(
		(price, [name, option, value]) => onlyWith([name], option, value, price),
		table,
	);
}

/**
 * Leaves the total unknown once a request sets an option that the page does not mention, unless it is
 * known to be harmless. New options are therefore never assumed to be free.
 */
function limitOthers(
	schema: JsonSchema,
	understood: string[],
	assumed: Set<string>,
	isFlat: boolean,
) {
	const conditions: Condition[] = [];
	const only: [string, JsonSchema, Json][] = [];
	const unset: string[][] = [];
	for (const [name, option] of Object.entries(schema.properties ?? {})) {
		if (understood.includes(name) || isHarmless(name, option)) continue;
		// Images of any size cost the same where the page shows one price and no tiers.
		if (isFlat && name === "size") continue;
		const { default: usual, enum: values = [], minItems = 0 } = option;
		const numbers = values.filter((value) => typeof value === "number");
		if (assumed.has("no audio") && name === "audio_enable") only.push([name, option, false]);
		else if (assumed.has("lowest frame rate") && name === "fps" && numbers.length)
			only.push([name, option, Math.min(...numbers)]);
		else if (imageName.test(name)) conditions.push(atMost(Math.max(1, minItems), [[name]]));
		else if (schema.required?.includes(name) || decisive.test(name))
			throw new Error(`The page does not say whether ${name} changes the price.`);
		// The amount is for one result.
		else if (name === "n") only.push([name, option, 1]);
		// A rule reads zero and less as unknown.
		else if (
			typeof usual === "string" ||
			typeof usual === "boolean" ||
			(typeof usual === "number" && usual > 0)
		)
			conditions.push({ on: { kind: "field", path: [name] }, equals: usual });
		else unset.push([name]);
	}
	if (unset.length)
		conditions.push({ on: { kind: "quantity", name: "present", paths: unset }, equals: false });
	return { conditions, only };
}

/** Options whose default matters too, so leaving them out does not make the price certain. */
const decisive = /^(?:size|resolution|duration|seconds|length)$/;
const imageName = /(?:^|_)images?$/;
const pathsOf = (schema: JsonSchema, pattern: RegExp) =>
	Object.keys(schema.properties ?? {}).flatMap((name) => (pattern.test(name) ? [[name]] : []));

/** Whether an option cannot change a price: it has one value, or only steers what the result shows. */
const isHarmless = (name: string, { enum: values }: JsonSchema) =>
	values?.length === 1 ||
	harmless.has(name) ||
	(name === "output_format" && values?.every((it) => /^(?:jpe?g|png|webp)$/.test(String(it))));

const atMost = (most: number, paths: string[][]): Condition => {
	const count: PriceRule = { kind: "quantity", name: "count", paths };
	return { on: { kind: "max", of: [count, { kind: "number", value: most }] }, equals: most };
};

function readRate({ labels, price, addOns }: Row): Rate {
	if (price.endsWith(estimated))
		throw new Error("It is billed by tokens, which are counted later.");
	const rate = { labels, amount: amountOf(price), clip: 0, image: 0, freeImages: 0 };
	if (!(rate.amount > 0)) throw new Error(`Not understood: the price "${price}".`);
	for (const addOn of addOns) {
		const [, amount = "", kind, free = 0] =
			/^\+ (\$[\d.]+) per input (video second|image)(?: \(first (\d+) included\))?$/.exec(addOn) ??
			[];
		const key = kind === "image" ? "image" : "clip";
		if (!(amountOf(amount) > 0) || rate[key] || (free && key === "clip"))
			throw new Error(`Not understood: "${addOn}".`);
		rate[key] = amountOf(amount);
		if (key === "image") rate.freeImages = Number(free);
	}
	return rate;
}

const amountOf = (text: string) => Number(/^\$(\d+(?:\.\d+)?)$/.exec(text)?.[1]);

const assumption =
	/^prices assume the default request(?:: (no audio|no input video|lowest frame rate))?$/;
const included = /^the first (?:(\d+) )?input images? (?:is|are) free$/;

/** Checks that every sentence has a known meaning that agrees with the rows. */
function understand(text: string[], rows: Row[], rates: Rate[], isPerSecond: boolean) {
	const said = text.map(plain);
	const assumed = new Set(said.flatMap((sentence) => assumption.exec(sentence)?.[1] ?? []));
	const free = said.flatMap((sentence) => included.exec(sentence) ?? []);
	const freeImages = free.length ? Number(free[1] ?? 1) : 0;
	const statesClips = assumed.has("no input video") || rates.every(({ clip }) => clip);
	let clipLimit: number | undefined;
	const meanings: [RegExp, (match: RegExpExecArray) => boolean][] = [
		[/^failed requests are not billed and do not consume the free quota$/, () => true],
		[sale, () => true],
		[assumption, () => true],
		[
			/^prices use the model's default size$/,
			() => rows.every(({ labels }) => labels.some((label) => sizeLabel.test(label))),
		],
		[
			/^generated images will be billed at approximately (\$[\d.]+) each$/,
			([, each = ""]) =>
				!isPerSecond &&
				rows.some(({ price, standard }) =>
					[price, standard].some((amount) => amountOf(amount) === amountOf(each)),
				),
		],
		[included, () => rates.every((rate) => rate.freeImages === freeImages)],
		[
			/^each (additional )?input image adds (\$[\d.]+)$/,
			([, additional, amount = ""]) =>
				!!additional === !!freeImages && rates.every(({ image }) => image === amountOf(amount)),
		],
		[
			/^this model is billed by the output video duration in seconds$/,
			() => isPerSecond && rates.every(({ clip }) => !clip),
		],
		[
			/^this model is billed by the input and output video duration in seconds$/,
			() => isPerSecond && statesClips,
		],
		[
			/^output videos are billed at the selected resolution's per-second rate$/,
			() => isPerSecond && rows.every(({ labels }) => labels.length > 0),
		],
		[
			/^input cost = \$[\d.]+(?:-\$[\d.]+)? per second (?:\(depending on the selected resolution\) )?x input video duration$/,
			() => isPerSecond && statesClips,
		],
		[
			/^billable duration = input video duration(?: \(up to (\d+) seconds\))? \+ output video duration$/,
			([, limit]) => {
				if (limit) clipLimit = Number(limit);
				// The page rounds the two rates separately.
				return rates.every(({ amount, clip }) => Math.abs(clip / amount - 1) < 0.03);
			},
		],
		[
			/^billable duration = output video duration \+ max\(input video duration, output video duration\)$/,
			// Only the price without a clip is certain.
			() => assumed.has("no input video"),
		],
	];
	for (const [index, sentence] of said.entries()) {
		const found = meanings.flatMap(([pattern, agrees]) => {
			const match = pattern.exec(sentence);
			return match ? [agrees(match)] : [];
		});
		if (!found.length) throw new Error(`Not understood: "${text[index]}".`);
		if (found.includes(false)) throw new Error(`Its prices do not agree with "${text[index]}".`);
	}
	return { clipLimit, assumed };
}

const sizeLabel = /^size (?=\S)/i;
/** A tier such as 720P or 1.5K. */
const resolution = /^(\d+(?:\.\d+)?)([pk]?)$/i;
const rank = (value: string) => {
	const [, number, unit = ""] = resolution.exec(value) ?? [];
	return Number(number) * (unit.toLowerCase() === "k" ? 1_000 : 1);
};

/** Finds the option and the value that each part of a tier's name stands for. */
function readLabels(rates: Rate[], schema: JsonSchema) {
	const names = rates.map(({ labels }) => labels.map((label) => label.replace(sizeLabel, "")));
	if (names.every((parts) => !parts.length || plainTiers.includes(parts.join())))
		return { options: [], rows: rates.map((rate) => ({ when: [], rate })) };
	if (new Set(names.map(String)).size !== names.length)
		throw new Error("Several tiers have the same name.");
	if (names.some((parts) => parts.length !== names[0]?.length))
		throw new Error("Only some of its tiers name every option.");
	const chosen = (names[0] ?? []).map((_, at) => {
		const offered = [...new Set(names.map((parts) => parts[at] ?? ""))];
		const isOffered = (value: Json) =>
			offered.some((name) => name.toLowerCase() === String(value).toLowerCase());
		const [option, ...others] = Object.entries(schema.properties ?? {}).filter(
			([, { enum: values }]) => values?.some(isOffered),
		);
		if (!option || others.length)
			throw new Error(`No single option of the model offers ${offered.join(", ")}.`);
		const [name, { enum: values = [] }] = option;
		const known = new Map(values.map((value) => [String(value).toLowerCase(), value]));
		const strange = offered.find((it) => !known.has(it.toLowerCase()) && !resolution.test(it));
		if (strange !== undefined) throw new Error(`${name} does not offer ${strange}.`);
		// The page can show the price of a smaller size that it does not name as that of the next tier.
		for (const value of values.filter((it) => !isOffered(it)).map(String)) {
			if (Number.isNaN(rank(value))) throw new Error(`The page has no price for ${name} ${value}.`);
			const [next] = offered
				.filter((it) => rank(it) > rank(value))
				.sort((a, b) => rank(a) - rank(b));
			if (next) known.delete(next.toLowerCase());
		}
		return { name, known };
	});
	const rows = names.flatMap((parts, index) => {
		const when = chosen.flatMap(({ name, known }, at): Condition[] => {
			const equals = known.get(parts[at]?.toLowerCase() ?? "");
			return equals === undefined ? [] : [{ on: { kind: "field", path: [name] }, equals }];
		});
		const rate = rates[index];
		return rate && when.length === chosen.length ? [{ when, rate }] : [];
	});
	if (!rows.length) throw new Error("No tier of the page is certain for the model's options.");
	return { options: chosen.map(({ name }) => name), rows };
}
