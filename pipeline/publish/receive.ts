import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { isObject } from "../../src/lib/core/json";
import type { ModelKey } from "../../src/lib/core/model";
import { parseJson, type ReadFile, readFiles, readIndex } from "../../src/lib/server/catalog/check";
import type { Entry } from "../providers";
import type { Note } from "../source";
import type { Files } from "./branch";

const sizeLimit = 10_000_000;
const clockSlackMs = 5 * 60_000;

/** A provider with the license from this checkout, which its data must carry unchanged. */
export type Provider = { provider: string; license?: string };
export const trusted = (loaded: Entry[]): Provider[] =>
	loaded.map(({ source, license }) => ({ provider: source.provider, license }));

/** What a build says about one provider: the parts that a person may want to look at. */
export type Findings = { provider: string; kept: ModelKey[]; notes: Note[] };

/**
 * Checks a folder from the job that read provider pages. Everything in it is hostile until then. It
 * is read once, so what was checked is what the caller gets.
 */
export async function receive(folder: string, providers: Provider[]) {
	const files = new Map<string, Buffer>();
	for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
		if (entry.isDirectory()) continue;
		const file = join(entry.parentPath, entry.name);
		const path = relative(folder, file);
		const { size } = await lstat(file);
		if (!entry.isFile() || size > sizeLimit || files.size > 100)
			throw new Error(`${JSON.stringify(path)} does not belong in a catalog.`);
		files.set(path, await readFile(file));
	}
	const read = readerOf(files);
	const index = await readPastIndex(read);
	const { builtAt } = index;

	const changes = `changes/${builtAt.slice(0, 10)}.json`;
	const expected = providers.flatMap(({ provider, license }) => [
		`${provider}/models.json`,
		`${provider}/evidence.json`,
		...(license ? [`${provider}/LICENSE`] : []),
	]);
	expected.push(changes);
	requireSame(Object.keys(index.files), expected);
	requireSame([...files.keys()], [...expected, "index.json"]);
	const { models } = await readFiles(index, read, () => true);
	// As bytes, since decoding would drop a byte order mark.
	for (const { provider, license } of providers)
		if (license && !files.get(`${provider}/LICENSE`)?.equals(Buffer.from(license)))
			throw new Error(`${provider}/LICENSE is not the license in this checkout.`);

	const contentOf = (path: string) => files.get(path) ?? new Uint8Array();
	for (const { provider } of providers) {
		const path = `${provider}/evidence.json`;
		parseEvidence(contentOf(path), path);
	}
	const findings = parseRows(contentOf(changes), changes, isFindingsOf(providers)) as Findings[];
	return { files, models, builtAt, findings };
}

export const readerOf =
	(files: Files): ReadFile =>
	async (path, limit) => {
		const content = files.get(path);
		if (!content || content.byteLength > limit) throw new Error(`${path} is missing or too large.`);
		return content;
	};

/** An app that has a catalog from the future would never take another one. */
export async function readPastIndex(read: ReadFile) {
	const { index } = await readIndex(read);
	if (Date.parse(index.builtAt) > Date.now() + clockSlackMs)
		throw new Error("The catalog was built in the future.");
	return index;
}

function parseRows(content: Uint8Array, path: string, fits: (row: unknown) => boolean) {
	const list = parseJson(content);
	if (!Array.isArray(list) || !list.every(fits))
		throw new Error(`${path} has an unexpected shape.`);
	return list;
}

export const parseEvidence = (content: Uint8Array, path: string) =>
	parseRows(content, path, isEvidence);

function requireSame(names: string[], expected: string[]) {
	const wrong = new Set(names).symmetricDifference(new Set(expected));
	if (wrong.size)
		throw new Error(`Unexpected or missing files: ${JSON.stringify([...wrong]).slice(0, 500)}`);
}

const hasTexts = (value: unknown, ...names: string[]) =>
	isObject(value) && names.every((name) => typeof value[name] === "string");
const isKey = (value: unknown) => hasTexts(value, "provider", "operation", "id");
const isEvidence = (row: unknown) =>
	isObject(row) &&
	isKey(row.model) &&
	Array.isArray(row.path) &&
	row.path.every((name) => typeof name === "string") &&
	hasTexts(row, "url", "readAt", "hash", "quote");
const isFindingsOf = (providers: Provider[]) => (row: unknown) =>
	isObject(row) &&
	providers.some(({ provider }) => provider === row.provider) &&
	Array.isArray(row.kept) &&
	row.kept.every(isKey) &&
	Array.isArray(row.notes) &&
	row.notes.every((note) => hasTexts(note, "about", "subject", "text"));
