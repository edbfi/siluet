/**
 * Reads the price lists that need a token, and prints them for the job that builds the catalog.
 *
 *     TOAPIS_PRICING_TOKEN=... bun pipeline/publish/prices.ts
 *
 * Only this job has the token, and it reads nothing else. Without a token it prints nothing.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import { loadProviders } from "../build";
import { politeGet } from "../get";
import { readPriceList } from "../prices/price-list";
import type { Get, Source } from "../source";

/** The next job gets the text in an environment variable, which Linux limits to 128 KiB. */
const textLimit = 120_000;

export type Replies = Record<string, string>;

export async function record(source: Source, token: string | undefined, get: Get) {
	const replies: Replies = {};
	if (source.format !== "doc-pages" || !token) return replies;
	const { notes } = await readPriceList(
		source.prices,
		async (url, options) => {
			if (!options?.token) throw new Error("Read later, without a token.");
			replies[url] = await get(url, options);
			return replies[url];
		},
		"",
		token,
	);
	const problem = notes.find(({ subject }) => subject === source.prices.account);
	if (problem) throw new Error(problem.text);
	return replies;
}

/** Answers requests for a price list from what was recorded, and passes on all others. */
export const replay =
	(replies: Replies, get: Get): Get =>
	async (url, options) => {
		if (!options?.token) return get(url);
		const reply = replies[url];
		if (reply === undefined) throw new Error("This page of the price list was not recorded.");
		return reply;
	};

export function pack(replies: Replies) {
	if (!Object.keys(replies).length) return "";
	const text = gzipSync(JSON.stringify(replies)).toString("base64");
	if (text.length > textLimit) throw new Error("The price lists are too large to hand over.");
	return text;
}

export const unpack = (text: string): Replies =>
	text ? JSON.parse(gunzipSync(Buffer.from(text, "base64")).toString()) : {};

if (import.meta.main) {
	const all = await Promise.all(
		(await loadProviders()).map(({ source, token }) =>
			record(source, token, politeGet(source.hosts)),
		),
	);
	console.log(pack(Object.assign({}, ...all)));
}
