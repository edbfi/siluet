import type { Json, JsonObject } from "../../src/lib/core/json";
import type { ModelKey, ModelSpec } from "../../src/lib/core/model";
import type { Price } from "../../src/lib/core/price";
import type { JsonSchema } from "../../src/lib/core/schema";
import { FinalError } from "../get";
import { asObject, options } from "../schema";
import type { Context, Get, Note, PriceBook, Priced, PriceReader } from "../source";
import { agrees, dependsOnOperation, type Guide, guidePrice, readGuide } from "./guide";

type PriceGuides = {
	/** A public list with one example price for each model. */
	list: string;
	/** Start of the address of a public page for each model, which ends with its ID. */
	guides: string;
	/** Name of the price tables in the data of such a page. */
	field: string;
};

/** After as many pages in a row that fail, the site is left alone until the next build. */
const patience = 3;

/**
 * Reads a guide page with a complete price table for each model, and a list with one example price
 * for each, which must agree with the table. A price that does not depend on the operation gives no
 * total for an ID that has several.
 */
export const priceGuides =
	(source: PriceGuides): PriceReader =>
	(context, models) =>
		readPrices(source, context, models);

async function readPrices(
	{ list, guides, field }: PriceGuides,
	{ corrections, get, readAt }: Context,
	models: ModelKey[],
): Promise<PriceBook> {
	const operations = Map.groupBy(models, ({ id }) => id);
	const notes: Note[] = [];
	const report = (subject: string, error: unknown) =>
		notes.push({ about: "price", subject, text: (error as Error).message, urgent: true });
	const examples = await readList(list, get).catch((error) => void report(list, error));
	const isListWhole = !!examples && !examples.delete(nameless);
	if (examples && !isListWhole)
		report(list, new Error("Some entries of the price list have no name."));
	const tables = new Map<string, Guide | null>();
	const unread = new Set<string>();
	let failures = 0;
	for (const id of operations.keys()) {
		const name = id.toLowerCase();
		// The page of a family holds several models. One without a price here may have it on its own page.
		if (tables.get(name)) continue;
		if (failures === patience) {
			unread.add(id);
			continue;
		}
		const url = guides + name.replaceAll(".", "-");
		const html = await get(url).catch((error: Error) => error);
		if (html instanceof Error) {
			if (html instanceof FinalError && html.status === 404) continue;
			failures++;
			unread.add(id);
			report(url, html);
			continue;
		}
		failures = 0;
		try {
			for (const [model, guide] of readGuide(html, field))
				if (guide || !tables.has(model)) tables.set(model, guide);
		} catch (error) {
			unread.add(id);
			report(url, error);
		}
	}
	return {
		notes,
		priceOf(spec, data): Priced {
			const into: Note[] = [];
			const words = corrections.free?.[spec.operation];
			if (words && !data) return { state: "unread" };
			if (words && data?.isFree) return { state: "read", price: freePrice(words, readAt) };
			if (words)
				into.push({
					about: "price",
					subject: `${spec.operation} ${spec.id}`,
					text: `Its page does not say "${words}"`,
					urgent: true,
				});
			let found: Price | undefined;
			const example = examples?.get(spec.id.toLowerCase());
			const guide = tables.get(spec.id.toLowerCase());
			const note = (text: string, urgent?: true) =>
				into.push({ about: "price", subject: spec.id, text, ...(urgent && { urgent }) });
			if (guide) {
				const { price, problem, needsReview } = guidePrice(guide, spec, corrections, readAt);
				const { params, quote } = asObject(example?.default_quote);
				found = price;
				if (example && !agrees(guide, asObject(params), asObject(quote))) {
					delete price.rule;
					note("Its page and the price list state different prices.", true);
				} else if (problem) note(`${spec.operation}: ${problem}`, needsReview);
				const isOnlyOne = operations.get(spec.id)?.length === 1;
				if (price.rule && !isOnlyOne && !dependsOnOperation(guide, corrections)) {
					delete price.rule;
					note(`${spec.operation}: The page does not say which operation its prices are for.`);
				}
			}
			if (example) compareOptions(example, spec, into);
			const isUnread = !examples || (!guide && unread.has(spec.id));
			if (isUnread) return { state: "unread", notes: into };
			if (guide !== null || example) return { state: "read", price: found, notes: into };
			// What could not be read may be what has its price.
			return { state: unread.size || !isListWhole ? "unread" : "none", notes: into };
		},
	};
}

const freePrice = (text: string, readAt: string): Price => ({
	currency: "USD",
	basis: "exact",
	rule: { kind: "number", value: 0 },
	text,
	readAt,
});

/** Writes a value from the price list the way the page writes it, such as `5s` as 5. */
function asOffered(value: Json, option: JsonSchema): Json {
	if (option.type === "integer" || option.type === "number") {
		const number = typeof value === "string" ? Number(value.replace(/s$/, "")) : value;
		return typeof number === "number" && Number.isFinite(number) ? number : value;
	}
	const offered = [
		...(option.enum ?? []),
		...(option["x-suggestions"] ?? []),
		option.default ?? value,
	];
	return (
		offered.find((choice) => String(choice).toLowerCase() === String(value).toLowerCase()) ?? value
	);
}

/** Key of the entries whose name cannot be read. */
const nameless = "";

async function readList(url: string, get: Get) {
	const { data } = asObject(JSON.parse(await get(url)));
	const entries = Array.isArray(data) ? data.map(asObject) : [];
	const name = ({ model_name }: JsonObject) =>
		typeof model_name === "string" ? model_name.toLowerCase() : nameless;
	if (!entries.some(name)) throw new Error("The public price list has a different layout.");
	return new Map(entries.map((entry) => [name(entry), entry]));
}

/** Reports values that only one of the page and the price list offers. */
function compareOptions(entry: JsonObject, spec: ModelSpec, notes: Note[]) {
	for (const [name, details] of Object.entries(asObject(entry.param_schema))) {
		const { values } = asObject(details);
		const option = options(spec.input).find(([path]) => path.at(-1) === name)?.[1];
		const offered = option?.enum ?? option?.["x-suggestions"];
		if (!Array.isArray(values) || !option || !offered) continue;
		const missing = values.filter((value) => {
			const written = asOffered(value, option);
			return !offered.some((choice) => String(choice) === String(written));
		});
		if (missing.length)
			notes.push({
				about: "option",
				subject: spec.id,
				text: `Only the price list offers ${name} ${missing.join(", ")}.`,
			});
	}
}
