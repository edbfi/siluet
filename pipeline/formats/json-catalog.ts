import { isDeepStrictEqual } from "node:util";
import { isObject, type Json, type JsonObject } from "../../src/lib/core/json";
import type { ModelSpec, OutputKind } from "../../src/lib/core/model";
import { sha256 } from "../fingerprint";
import { asObject, cleanSchema } from "../schema";
import type { Context, Draft, Get, ModelReader, Note, Reading } from "../source";
import { evidenceOf } from "./evidence";

const pageLimit = 60;

/** A paged JSON list that already holds a JSON Schema for each model. */
type JsonCatalog = {
	url: string;
	operation: string;
	/** Which studio lists each of the provider's categories. Other categories are left out. */
	categories: Record<string, OutputKind>;
};

/** The price reader gets each entry's `billing`, and the text around it that may mention money. */
export const jsonCatalog =
	(source: JsonCatalog): ModelReader =>
	(context) =>
		readCatalog(source, context);

async function readCatalog(
	source: JsonCatalog,
	{ provider, get, readAt }: Context,
): Promise<Reading> {
	const rows = await readRows(source.url, get);
	const drafts: Draft[] = [];
	const notes: Note[] = [];
	const listed = new Map<string, { row: JsonObject; draft: Draft }>();
	const leftOut = new Set<string>();
	let isIncomplete = false;
	for (const [at, entry] of rows.entries()) {
		const row = asObject(entry);
		const { model_id: id, category } = row;
		if (typeof id !== "string" || !id) {
			isIncomplete = true;
			const text = `Entry ${at + 1} has no readable model ID.`;
			notes.push({ about: "page", subject: source.url, text, urgent: true });
			continue;
		}
		const isReadable = typeof category === "string" && category !== "";
		const output =
			isReadable && Object.hasOwn(source.categories, category)
				? source.categories[category]
				: undefined;
		if (isReadable && !output) {
			leftOut.add(category);
			continue;
		}
		const note = (about: Note["about"], text: string, urgent?: true) =>
			notes.push({ about, subject: id, text, ...(urgent && { urgent }) });
		const known = listed.get(id);
		if (known) {
			if (isDeepStrictEqual(known.row, row)) continue;
			known.draft.spec = undefined;
			note("model", "The catalog describes it twice, in different ways.", true);
			continue;
		}
		const from = { url: source.url, readAt, hash: sha256(JSON.stringify(row)) };
		const key = { provider, operation: source.operation, id };
		const draft: Draft = { key, evidence: [], spec: undefined };
		drafts.push(draft);
		listed.set(id, { row, draft });
		try {
			if (!output) throw new Error("Its entry has no readable category.");
			const input = cleanSchema(row.input_schema, (path, text) =>
				note("option", `${path.join(".")}: ${text}`),
			);
			const description = typeof row.description === "string" ? row.description : undefined;
			const spec: ModelSpec = {
				...key,
				title: typeof row.title === "string" && row.title ? row.title : id,
				...(description ? { description } : {}),
				output,
				input,
				examples: (Array.isArray(row.examples) ? row.examples : []).filter(isObject),
				source: from,
			};
			draft.evidence = evidenceOf(spec);
			draft.spec = spec;
			draft.priceData = { billing: row.billing ?? null, input: row.input_schema ?? null };
		} catch (error) {
			note("model", (error as Error).message, true);
		}
	}
	if (leftOut.size)
		notes.push({
			about: "page",
			subject: source.url,
			text: `Left out these categories: ${[...leftOut].sort().join(", ")}.`,
		});
	return { drafts, notes, listings: [new Set(listed.keys())], unread: [], isIncomplete };
}

async function readRows(url: string, get: Get): Promise<Json[]> {
	const rows: Json[] = [];
	const cursors = new Set<string>();
	let address = new URL(url);
	for (let page = 0; page < pageLimit; page++) {
		const reply = JSON.parse(await get(address.href)) as Json;
		const data = isObject(reply) ? reply.data : undefined;
		if (!isObject(data) || !Array.isArray(data.items)) throw new Error(`${url} has no items`);
		rows.push(...data.items);
		const cursor = data.next_cursor;
		if (typeof cursor !== "string" || !cursor) return rows;
		if (cursors.has(cursor)) throw new Error(`${url} repeats a page`);
		cursors.add(cursor);
		address = new URL(url);
		address.searchParams.set("cursor", cursor);
	}
	throw new Error(`${url} has more than ${pageLimit} pages`);
}
