/**
 * Builds the model catalog from the providers' public pages.
 *
 *     bun pipeline/build.ts --out <folder> [--previous <folder>]
 *
 * It needs no key and costs nothing.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { modelKey } from "../src/lib/core/model";
import { drivers } from "../src/lib/providers";
import { check } from "./check";
import { changesOf, keyOf, merge } from "./compare";
import { politeGet } from "./get";
import { applyPrices } from "./price";
import type { Context, Corrections, Draft, Get, Note, PriceBook, Reading, Source } from "./source";
import { type Built, readPrevious, writeCatalog } from "./write";

/** `license` is the text of the license that must accompany the provider's data. */
type Entry = { source: Source; corrections: Corrections; license?: string };

/** Every provider in the app's list, with the source and corrections from its folder. */
export function loadProviders(): Promise<Entry[]> {
	return Promise.all(
		drivers.map(async ({ id, operations }) => {
			const folder = `../src/lib/providers/${id}`;
			const { source }: { source: Omit<Source, "operations"> } = await import(`${folder}/source`);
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

/**
 * Builds one provider: reads its models, then its prices, and combines both with the last catalog.
 * Models and prices that cannot be read keep their last version, each without the other.
 */
export async function buildProvider(
	{ source, corrections, license }: Entry,
	/** Folders with an earlier catalog. The first that has the provider counts. */
	previousFolders: string[],
	readAt: string,
	get: Get = politeGet(source.hosts),
): Promise<Built & { examples: { all: number; fit: number } }> {
	const { provider, operations } = source;
	const context: Context = { provider, operations, corrections, get, readAt };
	const previous = await readPrevious(previousFolders, provider);
	const notes: Note[] = [];
	const report = (what: string, error: Error) => {
		const text = `Its ${what} stay as they were: ${error.message}`;
		notes.push({ about: "provider", subject: provider, text, urgent: true });
	};

	// The bundled copy has no evidence, only the main page of each model.
	const described = new Set([
		...previous.evidence.map(({ url }) => url),
		...previous.models.map(({ source }) => source.url),
	]);
	const reading = await source.models({ ...context, described }).catch((error: Error): Reading => {
		if (!previous.models.length) throw error;
		report("models", error);
		return { drafts: [], notes: [], listings: [], unread: [provider] };
	});
	const drafted = new Set(reading.drafts.map(({ key }) => key.id));
	const isWhole = !reading.unread.length && !reading.isIncomplete;
	// An operation that a complete reading no longer has is gone, so no price can be for it.
	const last = previous.models.filter(({ id }) => !(isWhole && drafted.has(id)));
	const known = [...reading.drafts.map(({ key }) => key), ...last.map(keyOf)];
	const keys = [...new Map(known.map((key) => [modelKey(key), key])).values()];
	let isPriceRead = true;
	const book = await source.prices(context, keys).catch((error: Error): PriceBook => {
		isPriceRead = false;
		report("prices", error);
		return { notes: [], priceOf: () => ({ state: "unread" }) };
	});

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
	const merged = merge(previous.models, sorted, {
		listings: [...reading.listings, ...(book.listing ? [book.listing] : [])],
		// The price page may be the one that still lists a model.
		unread: isPriceRead ? reading.unread : [...reading.unread, "prices"],
		isIncomplete: reading.isIncomplete,
	});

	const kept = new Set(merged.kept.map(modelKey));
	const present = new Set(merged.models.map(modelKey));
	const fresh = sorted.passed.filter(
		({ key }) => present.has(modelKey(key)) && !kept.has(modelKey(key)),
	);
	// A page whose options cannot be used may still say that the model is no longer free.
	const broken = checked.failed.map((draft) => ({ ...draft, spec: undefined }));
	const drafts = new Map(
		[...broken, ...sorted.passed].map((draft) => [modelKey(draft.key), draft]),
	);
	const priced = applyPrices(merged.models, previous.models, book, drafts);
	return {
		provider,
		models: priced.models,
		evidence: [
			...previous.evidence.filter(({ model }) => kept.has(modelKey(model))),
			...fresh.flatMap(({ evidence }) => evidence),
		],
		changes: {
			added: merged.added,
			changed: changesOf(previous.models, priced.models),
			withdrawn: merged.withdrawn,
			kept: merged.kept,
		},
		notes: [
			...notes,
			...checked.notes,
			...undescribed(reading, book),
			...book.notes,
			...merged.notes,
			...priced.notes,
		],
		examples: checked.examples,
		...(license ? { license } : {}),
	};
}

/** Models that only the price page still names. */
function undescribed({ listings, leftOut }: Reading, { listing }: PriceBook): Note[] {
	if (!listings.length) return [];
	return [...(listing ?? [])]
		.filter((id) => !leftOut?.has(id) && !listings.some((ids) => ids.has(id)))
		.map((subject) => {
			const text = "It has a price but no readable page describes it.";
			return { about: "model", subject, text };
		});
}

/**
 * Builds every provider. Whatever goes wrong with one, it keeps its last catalog and does not hold up
 * the others. Only one without a last catalog stops the build.
 */
export function buildAll(entries: Entry[], previousFolders: string[], readAt: string, get?: Get) {
	// Different hosts, so reading them together stays polite.
	return Promise.all(
		entries.map((entry) =>
			buildProvider(entry, previousFolders, readAt, get)
				.catch((error: Error) => {
					const fail = () => Promise.reject(error);
					const source = { ...entry.source, models: fail, prices: fail };
					return buildProvider({ ...entry, source }, previousFolders, readAt, get);
				})
				.catch(({ message }: Error) => {
					const { provider } = entry.source;
					throw new Error(`${provider} failed and cannot keep a last catalog: ${message}`);
				}),
		),
	);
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
	const previous = values.previous ? [values.previous] : [];
	const built = await buildAll(await loadProviders(), previous, now);
	await writeCatalog(values.out, built, now);
	for (const result of built) console.log(JSON.stringify(summarize(result), null, 2));
}
