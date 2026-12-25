/**
 * Builds the model catalog from the providers' public pages.
 *
 *     bun pipeline/build.ts --out <folder> [--previous <folder>]
 *
 * It needs no key. With a read-only `TOAPIS_PRICING_TOKEN` it also reads full price tables.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import type { Evidence } from "../src/lib/core/model";
import { modelKey } from "../src/lib/core/model";
import poyoCorrections from "../src/lib/providers/poyo/corrections.json";
import { source as poyo } from "../src/lib/providers/poyo/source";
import toapisCorrections from "../src/lib/providers/toapis/corrections.json";
import { source as toapis } from "../src/lib/providers/toapis/source";
import { check } from "./check";
import { compare } from "./compare";
import { politeGet } from "./get";
import { read } from "./read";
import type { Corrections, Get, Source } from "./source";
import { type Built, readPrevious, writeCatalog } from "./write";

type Entry = { source: Source; corrections: Corrections; token?: string };

const providers: Entry[] = [
	{ source: poyo, corrections: poyoCorrections as unknown as Corrections },
	{
		source: toapis,
		corrections: toapisCorrections as Corrections,
		token: process.env.TOAPIS_PRICING_TOKEN,
	},
];

export async function buildProvider(
	{ source, corrections, token }: Entry,
	previousFolder: string | undefined,
	readAt: string,
	get: Get = politeGet(source.hosts),
): Promise<Built & { examples: { all: number; fit: number } }> {
	const previous = await readPrevious(previousFolder, source.provider);
	const reading = await read(source, corrections, get, readAt, token);
	const checked = check(reading, corrections);
	const { models, changes, notes } = compare(previous.models, checked, reading);
	const kept = new Set(changes.kept.map(modelKey));
	const evidence: Evidence[] = [
		...previous.evidence.filter(({ model }) => kept.has(modelKey(model))),
		...checked.passed.flatMap(({ key, evidence }) => (kept.has(modelKey(key)) ? [] : evidence)),
	];
	const { license: file, provider } = source;
	const license = file
		? await readFile(new URL(`../src/lib/providers/${provider}/${file}`, import.meta.url), "utf8")
		: undefined;
	return {
		provider,
		models,
		evidence,
		changes,
		notes: [...checked.notes, ...notes],
		examples: checked.examples,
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
	// Different hosts, so reading them together stays polite.
	const built = await Promise.all(
		providers.map((entry) => buildProvider(entry, values.previous, now)),
	);
	await writeCatalog(values.out, built, now);
	for (const result of built) console.log(JSON.stringify(summarize(result), null, 2));
}
