import { type CatalogIndex, catalogFormat } from "../../src/lib/core/model";
import { NewerFormatError, parseModels, readNamed } from "../../src/lib/server/catalog/check";
import type { Note } from "../source";
import { type Files, type Git, listEarlier, type Published, readCommit } from "./branch";
import { type Provider, parseEvidence, readerOf, readPastIndex } from "./receive";

/**
 * The last good catalog, for the next build to start from and to be compared with. It has the models
 * and the evidence of each provider that was ever published. If the published catalog is damaged, the
 * notes say so, and it needs replacing.
 */
export type Last = { files: Files; notes: Note[] };

type Good = { content: Uint8Array; entry: CatalogIndex["files"][string]; builtAt: string };

/**
 * Takes each file from the newest commit where it is good, so damage to one costs no other its last
 * version. Only what a commit contains can be damage: a failure of Git, or a catalog in a newer
 * format, stops the run.
 */
export async function findLast(
	git: Git,
	from: string,
	{ commit, files }: Published,
	providers: Provider[],
): Promise<Last> {
	const wanted = providers.flatMap(({ provider }) => [
		`${provider}/models.json`,
		`${provider}/evidence.json`,
	]);
	const tip = await check(files);
	const found = new Map<string, Good>();
	const take = ({ good }: Awaited<ReturnType<typeof check>>) => {
		for (const path of wanted) {
			const file = good.get(path);
			if (file && !found.has(path)) found.set(path, file);
		}
		return wanted.filter((path) => !found.has(path));
	};
	let missing = take(tip);
	for (const earlier of missing.length ? await listEarlier(git, from, commit) : []) {
		const paths = ["index.json", ...missing];
		missing = take(await check(await readCommit(git, earlier, (path) => paths.includes(path))));
		if (!missing.length) break;
	}

	const named = Object.keys(tip.index?.files ?? {});
	const problems = tip.index
		? new Set([
				...named.filter((path) => !tip.good.has(path)),
				// One that no commit has belongs to a provider that is not published yet.
				...wanted.filter((path) => !named.includes(path) && found.has(path)),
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

/** The files of one commit that its index names and that are as a build wrote them. */
async function check(files: Files) {
	const read = readerOf(files);
	const index = await readPastIndex(read).catch((error) => {
		if (error instanceof NewerFormatError) throw error;
	});
	const good = new Map<string, Good>();
	for (const [path, entry] of Object.entries(index?.files ?? {}))
		try {
			const content = await readNamed(path, entry, read);
			const [provider = "", name] = path.split("/");
			// No reader accepts a provider without models.
			if (name === "models.json" && !parseModels(content, provider).length) continue;
			if (name === "evidence.json") parseEvidence(content, path);
			good.set(path, { content, entry, builtAt: index?.builtAt ?? "" });
		} catch {
			// It is damaged, so it is left out.
		}
	return { index, good };
}
