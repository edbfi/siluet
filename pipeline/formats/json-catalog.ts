import { isDeepStrictEqual } from "node:util";
import { isObject, type Json, type JsonObject } from "../../src/lib/core/json";
import type { ModelSpec } from "../../src/lib/core/model";
import { sha256 } from "../fingerprint";
import { readBilling } from "../prices/billing";
import type { Draft, Reading } from "../read";
import { asObject, cleanSchema, options } from "../schema";
import type { Corrections, Get, JsonCatalogSource, Note, Source } from "../source";

const pageLimit = 60;

export async function readJsonCatalog(
	source: Source & JsonCatalogSource,
	corrections: Corrections,
	get: Get,
	readAt: string,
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
		const evidence: Draft["evidence"] = [];
		const from = { url: source.url, readAt, hash: sha256(JSON.stringify(row)) };
		const key = { provider: source.provider, operation: source.operation, id };
		const draft: Draft = { key, evidence, spec: undefined };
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
			if (isObject(row.billing)) {
				const { price, problem, needsReview } = readBilling(
					row.billing,
					{ id, description, input, rawInput: row.input_schema ?? null },
					corrections,
					readAt,
				);
				spec.price = price;
				if (problem) note("price", problem, needsReview);
			} else note("price", "The catalog gives no price.");
			evidence.push({ model: key, path: [], ...from, quote: spec.title });
			for (const [path, option] of options(input))
				evidence.push({
					model: key,
					path,
					...from,
					quote: (option.description ?? JSON.stringify(option)).slice(0, 200),
				});
			draft.spec = spec;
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
