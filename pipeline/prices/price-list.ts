import type { Json, JsonObject } from "../../src/lib/core/json";
import type { ModelSpec } from "../../src/lib/core/model";
import type { JsonSchema } from "../../src/lib/core/schema";
import { FinalError } from "../get";
import { asObject, options } from "../schema";
import type { Corrections, DocPagesSource, Get, Note } from "../source";
import { agrees, dependsOnOperation, type Guide, guidePrice, readGuide } from "./guide";

type Prices = {
	notes: Note[];
	/**
	 * Adds the price of a model and reports where the list and its page differ. A price that does not
	 * depend on the operation gives no total for an ID that has several. The result is `unread` when the
	 * price could not be read this time, and `none` when the page says that there is no price and the
	 * list does not have the model.
	 */
	apply(spec: ModelSpec, hasOneOperation: boolean, notes: Note[]): "read" | "unread" | "none";
};

/**
 * Reads a guide page with a complete price table for each model, and a list with one example price
 * for each, which must agree with the table.
 */
export async function readPrices(
	{ list, guides, field }: DocPagesSource["prices"],
	ids: Iterable<string>,
	corrections: Corrections,
	get: Get,
	readAt: string,
): Promise<Prices> {
	const notes: Note[] = [];
	const report = (subject: string, error: unknown) =>
		notes.push({ about: "price", subject, text: (error as Error).message, urgent: true });
	const examples = await readList(list, get).catch((error) => void report(list, error));
	const isListWhole = !!examples && !examples.delete(nameless);
	if (examples && !isListWhole)
		report(list, new Error("Some entries of the price list have no name."));
	const found = new Map<string, Guide | null>();
	const unread = new Set<string>();
	let isRefused = false;
	for (const id of ids) {
		const name = id.toLowerCase();
		// The page of a family holds several models. One without a price here may have it on its own page.
		if (found.get(name)) continue;
		if (isRefused) {
			unread.add(id);
			continue;
		}
		const url = guides + name.replaceAll(".", "-");
		const html = await get(url).catch((error) => {
			if (error instanceof FinalError && error.status === 404) return;
			// Asking for the other pages as well would only bother a site that does not answer.
			isRefused = true;
			unread.add(id);
			report(url, error);
		});
		if (html === undefined) continue;
		try {
			for (const [model, guide] of readGuide(html, field))
				if (guide || !found.has(model)) found.set(model, guide);
		} catch (error) {
			unread.add(id);
			report(url, error);
		}
	}
	return {
		notes,
		apply(spec, hasOneOperation, into) {
			const example = examples?.get(spec.id.toLowerCase());
			const guide = found.get(spec.id.toLowerCase());
			const note = (text: string, urgent?: true) =>
				into.push({ about: "price", subject: spec.id, text, ...(urgent && { urgent }) });
			if (guide) {
				const { price, problem, needsReview } = guidePrice(guide, spec, corrections, readAt);
				const { params, quote } = asObject(example?.default_quote);
				spec.price = price;
				if (example && !agrees(guide, asObject(params), asObject(quote))) {
					delete price.rule;
					note("Its page and the price list state different prices.", true);
				} else if (problem) note(`${spec.operation}: ${problem}`, needsReview);
				if (price.rule && !hasOneOperation && !dependsOnOperation(guide, corrections)) {
					delete price.rule;
					note(`${spec.operation}: The page does not say which operation its prices are for.`);
				}
			}
			if (example) compareOptions(example, spec, into);
			if (!examples || (!guide && unread.has(spec.id))) return "unread";
			if (guide !== null || example) return "read";
			// What could not be read may be what has its price.
			return unread.size || !isListWhole ? "unread" : "none";
		},
	};
}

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
