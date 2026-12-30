import { type CatalogIndex, catalogFormat } from "../../src/lib/core/model";
import {
	NewerFormatError,
	OlderFormatError,
	parseModels,
	readNamed,
} from "../../src/lib/server/catalog/check";
import type { Note } from "../source";
import { type Files, type Git, listEarlier, type Published, readCommit } from "./branch";
import { type Provider, parseEvidence, readerOf, readPastIndex } from "./receive";

/**
 * The last good catalog, for the next build to start from and to be compared with. It has the models
 * and the evidence of each published provider. If the published catalog is damaged, the
 * notes say so, and it needs replacing.
 */
export type Last = { files: Files; notes: Note[] };

type Good = { content: Uint8Array; entry: CatalogIndex["files"][string]; builtAt: string };

/**
 * Takes the models and the evidence of each provider from the newest commit where they are good, so
 * damage to one costs no other its last version. Only what a commit contains can be damage: a failure
 * of Git, or a catalog in a newer format, stops the run.
 *
 * If the published catalog is in an older format, there is nothing to start from or to repair. The
 * build then starts from the copy that comes with Siluet, as before the first run.
 */
export async function findLast(
	git: Git,
	from: string,
	{ commit, files }: Published,
	providers: Provider[],
): Promise<Last | undefined> {
	const tip = await check(files);
	if (tip.isOlder) return undefined;
	const named = Object.keys(tip.index?.files ?? {});
	const present = [...files.keys(), ...named];
	const isPublished = ({ provider }: Provider) =>
		present.some((path) => path.startsWith(`${provider}/`));
	const isWhole = tip.index && providers.some(isPublished);
	// In a whole catalog, one without any file is not published yet. An older version of it, from before
	// it was removed, is no better than the bundled copy.
	const wanted = isWhole ? providers.filter(isPublished) : providers;
	const pathsOf = ({ provider }: Provider) =>
		[`${provider}/models.json`, `${provider}/evidence.json`] as const;

	const found = new Map<string, Good>();
	/** Evidence may be older than the models, which matter more, but it never describes later ones. */
	const take = ({ good }: Awaited<ReturnType<typeof check>>) => {
		for (const path of wanted.flatMap(pathsOf)) {
			const file = good.get(path);
			const models = path.replace("evidence.json", "models.json");
			if (file && !found.has(path) && (path === models || found.has(models))) found.set(path, file);
		}
		return found.size === wanted.length * 2;
	};
	if (!take(tip))
		for (const earlier of await listEarlier(git, from, commit))
			if (take(await check(await readCommit(git, earlier)))) break;

	const problems = isWhole
		? new Set([
				...named.filter((path) => !tip.good.has(path)),
				...wanted.flatMap(pathsOf).filter((path) => !named.includes(path)),
				...[...files.keys()].filter((path) => path !== "index.json" && !named.includes(path)),
			])
		: ["index.json"];
	const ownerOf = (path: string) =>
		providers.find(({ provider }) => path.startsWith(`${provider}/`))?.provider;
	const notes = providers.flatMap(({ provider }): Note[] => {
		const own = [...problems].filter((path) => (ownerOf(path) ?? provider) === provider);
		if (!own.length) return [];
		const models = `${provider}/models.json`;
		const start = found.has(models)
			? `the version of ${found.get(models)?.builtAt.slice(0, 10)}`
			: "the copy that comes with Siluet";
		const text =
			`The published catalog had a problem with ${own.slice(0, 5).join(", ")}.` +
			(tip.good.has(models) ? "" : ` This build started from ${start}.`);
		return [{ about: "provider", subject: provider, text, urgent: true }];
	});

	const index: CatalogIndex = {
		format: catalogFormat,
		builtAt:
			[...found.values()]
				.map(({ builtAt }) => builtAt)
				.sort()
				.at(-1) ?? "",
		files: Object.fromEntries([...found].map(([path, { entry }]) => [path, entry])),
	};
	const last: Files = new Map([...found].map(([path, { content }]) => [path, content]));
	return { files: last.set("index.json", Buffer.from(JSON.stringify(index))), notes };
}

/** The files of one commit that its index names and that are as a build writes them. */
async function check(files: Files) {
	const read = readerOf(files);
	let isOlder = false;
	const index = await readPastIndex(read).catch((error) => {
		if (error instanceof NewerFormatError) throw error;
		isOlder = error instanceof OlderFormatError;
	});
	const builtAt = index?.builtAt ?? "";
	const good = new Map<string, Good>();
	for (const [path, entry] of Object.entries(index?.files ?? {}))
		try {
			const content = await readNamed(path, entry, read);
			const [, provider = "", name] =
				/^(?!changes\/)([a-z0-9-]+)\/(models\.json|evidence\.json|LICENSE)$/.exec(path) ?? [];
			if (!name && path !== `changes/${builtAt.slice(0, 10)}.json`) continue;
			// No reader accepts a provider without models.
			if (name === "models.json" && !parseModels(content, provider).length) continue;
			if (name === "evidence.json") parseEvidence(content, path);
			good.set(path, { content, entry, builtAt });
		} catch {
			// It is damaged, so it is left out.
		}
	return { index, good, isOlder };
}
