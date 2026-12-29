import { isObject, type Json, type JsonObject } from "../../src/lib/core/json";
import type { OutputKind } from "../../src/lib/core/model";
import { sha256 } from "../fingerprint";
import { FinalError } from "../get";
import { readTiers, type Tiers, tierPrice } from "../prices/tiers";
import type { Draft, Reading } from "../read";
import { asObject, cleanSchema } from "../schema";
import type { Corrections, Get, Note, OpenApiSource, Source } from "../source";
import { isExcluded, matchOperation } from "./doc-pages";
import { evidenceOf } from "./evidence";
import { links } from "./markdown";

/** After this time the rest is left for another day, so a slow site does not hold up the others. */
const patienceMs = 8 * 60_000;

/** Stands for any text or address in an example that was generated from the schema. */
const placeholder = "example_value";

/** Reads the description beside every page in the provider's index, and one page with all prices. */
export async function readOpenApi(
	source: Source & OpenApiSource,
	corrections: Corrections,
	get: Get,
	readAt: string,
	described: Set<string>,
): Promise<Reading> {
	const notes: Note[] = [];
	const note = (about: Note["about"], subject: string, text: string, urgent?: true) =>
		notes.push({ about, subject, text, ...(urgent && { urgent }) });
	const pages = links(await get(source.index)).flatMap(({ url }) =>
		url.startsWith(source.pages) && url.endsWith(".md")
			? [`${source.specs}${url.slice(source.pages.length, -".md".length)}.json`]
			: [],
	);
	if (!pages.length) throw new Error(`${source.index} lists no pages`);
	const addresses = [...new Set(pages)];

	const unread: string[] = [];
	const miss = (url: string, text: string) => {
		unread.push(url);
		note("page", url, text, true);
	};
	const tiers = await get(source.prices)
		.then(readTiers)
		.catch((error: Error) => {
			unread.push(source.prices);
			note("price", source.prices, error.message, true);
		});

	const drafts: Draft[] = [];
	const documented = new Set<string>();
	const leftOut = new Set<string>();
	const undescribed: string[] = [];
	const otherRoutes = new Map<string, number>();
	let generated = 0;
	const deadline = Date.now() + patienceMs;
	for (const [at, url] of addresses.entries()) {
		if (Date.now() > deadline) {
			const rest = addresses.slice(at);
			unread.push(...rest);
			note("page", source.specs, `It took too long, so ${rest.length} were not read.`, true);
			break;
		}
		let text: string;
		try {
			text = await get(url);
		} catch (error) {
			// Such as a page with code samples, which describes no model.
			if (error instanceof FinalError && error.status === 404 && !described.has(url))
				undescribed.push(url);
			else miss(url, (error as Error).message);
			continue;
		}
		let found: ReturnType<typeof readRequests>;
		try {
			found = readRequests(text, source, corrections);
		} catch (error) {
			miss(url, (error as Error).message);
			continue;
		}
		const { info, requests, others } = found;
		for (const { route, id } of others) {
			otherRoutes.set(route, (otherRoutes.get(route) ?? 0) + 1);
			if (id) leftOut.add(id);
		}
		if (described.has(url) && others.length && !requests.length)
			miss(url, "It described a model before and now describes none.");
		for (const { operation, output, id, body } of requests) {
			documented.add(id);
			const key = { provider: source.provider, operation, id };
			const draft: Draft = { key, evidence: [], spec: undefined };
			drafts.push(draft);
			try {
				if (!output) throw new Error("Its operation does not say what it makes.");
				const input = cleanSchema(withoutModel(body.schema), (path, text) =>
					note("option", id, `${path.join(".")}: ${text}`),
				);
				const { model: _, ...example } = asObject(body.example);
				const isGenerated = holdsPlaceholder(example);
				if (isGenerated) generated++;
				const { title, description } = info;
				const spec: Draft["spec"] = {
					...key,
					title: (typeof title === "string" && title.replace(/ API$/, "")) || id,
					...(typeof description === "string" && description ? { description } : {}),
					output,
					input,
					// The other values of a generated example are arbitrary too.
					examples: isGenerated || !Object.keys(example).length ? [] : [example],
					source: { url, readAt, hash: sha256(text) },
				};
				const priced = tiers?.get(id);
				if (!tiers || priced instanceof Error) draft.isPriceUnread = true;
				else addPrice(spec, priced);
				if (priced instanceof Error) note("price", id, priced.message, true);
				draft.evidence = evidenceOf(spec);
				draft.spec = spec;
			} catch (error) {
				note("model", id, (error as Error).message, true);
			}
		}
	}

	function addPrice(spec: NonNullable<Draft["spec"]>, found: Tiers | undefined) {
		if (!found) {
			// The page says nothing about the model, which is not the same as having no price.
			spec.possiblyWithdrawn = true;
			note("price", spec.id, "The price page does not list it.");
			return;
		}
		const { price, problem, needsReview } = tierPrice(found, spec, corrections, readAt);
		spec.price = price;
		if (problem) note("price", spec.id, problem, needsReview);
	}

	for (const [route, count] of otherRoutes)
		note("route", `POST ${route}`, `Linked pages left out for this unknown route: ${count}.`);
	if (undescribed.length)
		note("page", source.index, `Links pages without a description: ${undescribed.join(", ")}`);
	if (generated)
		note("example", source.specs, `Examples left out for their placeholder values: ${generated}.`);
	for (const id of tiers?.keys() ?? [])
		if (!documented.has(id) && !leftOut.has(id))
			note("model", id, "It has a price but no readable page describes it.");
	return {
		drafts,
		notes,
		listings: [documented, ...(tiers ? [new Set(tiers.keys())] : [])],
		unread,
	};
}

type Request = { operation: string; output?: OutputKind; id: string; body: JsonObject };

/** The requests that the driver can send, and the routes of the others. */
function readRequests(text: string, { operations }: Source, corrections: Corrections) {
	const { info, paths } = asObject(JSON.parse(text));
	const posts = Object.entries(asObject(paths)).flatMap(([route, path]) =>
		isObject(path) && isObject(path.post) ? [{ route, post: path.post }] : [],
	);
	if (!posts.length) throw new Error("It describes no request.");
	const requests: Request[] = [];
	const others: { route: string; id?: string }[] = [];
	for (const { route, post } of posts) {
		if (isExcluded(route, corrections)) continue;
		const body = asObject(asObject(asObject(post.requestBody).content)["application/json"]);
		const { model } = asObject(asObject(body.schema).properties);
		const ids = asObject(model).enum;
		const only = Array.isArray(ids) && ids.length === 1 ? ids[0] : undefined;
		const id = typeof only === "string" && only ? only : undefined;
		const operation = matchOperation(operations, route);
		if (!operation) {
			others.push({ route, id });
			continue;
		}
		if (!id) throw new Error("It does not name one model.");
		requests.push({ operation: operation.name, output: operation.output, id, body });
	}
	return { info: asObject(info), requests, others };
}

/** The driver sends the model ID itself. */
function withoutModel(schema: Json | undefined): JsonObject {
	const { properties, required, ...rest } = asObject(schema);
	const { model: _, ...others } = asObject(properties);
	const names = Array.isArray(required) ? required.filter((name) => name !== "model") : [];
	return { ...rest, properties: others, required: names };
}

function holdsPlaceholder(value: Json): boolean {
	if (typeof value === "string") return value === placeholder;
	return isObject(value) || Array.isArray(value)
		? Object.values(value).some(holdsPlaceholder)
		: false;
}
