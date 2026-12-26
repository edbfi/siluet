/**
 * Builds the model catalog from the providers' public pages.
 *
 *     bun pipeline/build.ts --out <folder> [--previous <folder>]
 *
 * It needs no key and costs nothing.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import type { Evidence } from "../src/lib/core/model";
import { modelKey } from "../src/lib/core/model";
import { drivers } from "../src/lib/providers";
import { check } from "./check";
import { compare } from "./compare";
import { politeGet } from "./get";
import { type Draft, read } from "./read";
import type { Corrections, Get, Source, SourceFile } from "./source";
import { type Built, readPrevious, writeCatalog } from "./write";

/** `license` is the text of the license that must accompany the provider's data. */
type Entry = { source: Source; corrections: Corrections; license?: string };

/** Every provider in the app's list, with the source and corrections from its folder. */
export function loadProviders(): Promise<Entry[]> {
	return Promise.all(
		drivers.map(async ({ id, operations }) => {
			const folder = `../src/lib/providers/${id}`;
			const { source }: { source: SourceFile } = await import(`${folder}/source`);
			const text = (name: string) =>
				readFile(new URL(`${folder}/${name}`, import.meta.url), "utf8");
			return {
				source: { ...source, operations },
				corrections: JSON.parse(await text("corrections.json")),
				license: source.license && (await text(source.license)),
			};
		}),
	);
}

export async function buildProvider(
	{ source, corrections, license }: Entry,
	previousFolder: string | undefined,
	readAt: string,
	get: Get = politeGet(source.hosts),
): Promise<Built & { examples: { all: number; fit: number } }> {
	const previous = await readPrevious(previousFolder, source.provider);
	const described = new Set(previous.evidence.map(({ url }) => url));
	const reading = await read(source, corrections, get, readAt, described);
	const checked = await check(reading, corrections);
	// Several pages can describe one model. Without all of them, its last version is better.
	const partial = new Set(
		previous.evidence.flatMap(({ model, url }) =>
			reading.unread.includes(url) ? [modelKey(model)] : [],
		),
	);
	const isPartial = ({ key }: Draft) => partial.has(modelKey(key));
	const sorted = {
		passed: checked.passed.filter((draft) => !isPartial(draft)),
		failed: [...checked.failed, ...checked.passed.filter(isPartial)],
		excluded: checked.excluded,
	};
	const { models, changes, notes } = compare(previous.models, sorted, reading);
	const kept = new Set(changes.kept.map(modelKey));
	const evidence: Evidence[] = [
		...previous.evidence.filter(({ model }) => kept.has(modelKey(model))),
		...checked.passed.flatMap(({ key, evidence }) => (kept.has(modelKey(key)) ? [] : evidence)),
	];
	return {
		provider: source.provider,
		models,
		evidence,
		changes,
		notes: [...checked.notes, ...notes],
		examples: checked.examples,
		...(license ? { license } : {}),
	};
}

/**
 * Builds every provider. One that fails keeps its last catalog, so it does not hold up the others. It
 * throws if all of them fail, or if one that fails has no last catalog.
 */
export async function buildAll(
	entries: Entry[],
	previousFolder: string | undefined,
	readAt: string,
	get?: Get,
) {
	// Different hosts, so reading them together stays polite.
	const results = await Promise.all(
		entries.map((entry) =>
			buildProvider(entry, previousFolder, readAt, get).catch((error: Error) => ({ entry, error })),
		),
	);
	const errors = results.flatMap((result) => ("error" in result ? [result.error] : []));
	if (errors.length === results.length)
		throw new Error(`Every provider failed: ${errors.map(({ message }) => message).join("; ")}`);
	return Promise.all(
		results.map((result) =>
			"error" in result ? keepLast(result.entry, previousFolder, result.error) : result,
		),
	);
}

async function keepLast(
	{ source: { provider }, license }: Entry,
	previousFolder: string | undefined,
	error: Error,
): ReturnType<typeof buildProvider> {
	const { models, evidence } = await readPrevious(previousFolder, provider);
	if (!models.length)
		throw new Error(`${provider} has no earlier catalog, and its build failed: ${error.message}`);
	const kept = models.map(({ provider, operation, id }) => ({ provider, operation, id }));
	const text = `Its build failed, so its last catalog stays: ${error.message}`;
	return {
		provider,
		models,
		evidence,
		changes: { added: [], changed: [], withdrawn: [], kept },
		notes: [{ about: "provider", subject: provider, text, urgent: true }],
		examples: { all: 0, fit: 0 },
		...(license ? { license } : {}),
	};
}

export function summarize({
	provider,
	models,
	changes,
	notes,
	examples,
}: Awaited<ReturnType<typeof buildProvider>>) {
	const prices = { exact: 0, maximum: 0, list: 0, unknown: 0 };
	for (const { price } of models) prices[price?.rule ? price.basis : "unknown"]++;
	return {
		provider,
		models: new Set(models.map(({ id }) => id)).size,
		entries: models.length,
		operations: new Set(models.map(({ operation }) => operation)).size,
		examples: `${examples.fit} of ${examples.all} fit`,
		prices,
		added: changes.added.length,
		changed: changes.changed.length,
		withdrawn: changes.withdrawn.length,
		kept: changes.kept.length,
		notes: notes.length,
	};
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: { out: { type: "string" }, previous: { type: "string" } },
	});
	if (!values.out) throw new Error("Name the output folder with --out.");
	const now = new Date().toISOString();
	const built = await buildAll(await loadProviders(), values.previous, now);
	await writeCatalog(values.out, built, now);
	for (const result of built) console.log(JSON.stringify(summarize(result), null, 2));
}
