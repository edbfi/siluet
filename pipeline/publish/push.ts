/**
 * Publishes a built catalog as one commit on the catalog branch.
 *
 *     CATALOG_BASE=<commit or empty> bun pipeline/publish/push.ts <folder>
 *
 * The job that runs this can write to the repository. It takes the folder from a job that read
 * provider pages, so it treats every file in it as hostile.
 */
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
	type CatalogIndex,
	type Evidence,
	type ModelSpec,
	modelKey,
	type ProviderCatalog,
} from "../../src/lib/core/model";
import { parseJson } from "../../src/lib/server/catalog/check";
import { loadProviders } from "../providers";
import { branchRef, bundledCopy, type Files, findTip, openGit, readBranch, remote } from "./branch";
import { findLast } from "./last";
import { type Provider, receive, trusted } from "./receive";

const oldestMs = 7 * 24 * 60 * 60_000;

type Options = {
	folder: string;
	providers: Provider[];
	/** The commit that was published when the build started. Empty for a first build. */
	base: string;
	/** The copy that comes with Siluet. A provider without a readable last version is compared with it. */
	bundled?: string;
	to?: string;
	token?: string;
};

export async function publish({
	folder,
	providers,
	base,
	bundled = bundledCopy,
	to = remote,
	token,
}: Options) {
	const { files, models, builtAt } = await receive(folder, providers);
	const { git, folder: work } = await openGit();
	try {
		const published = await readBranch(git, to);
		if ((published?.commit ?? "") !== base) return "overtaken";
		const last = published && (await findLast(git, to, published, providers));
		if (
			published &&
			last &&
			!last.notes.length &&
			!hasChanged(published.files, files) &&
			!isOld(published.files, files, providers)
		)
			return "unchanged";
		await requireMost(last?.files, bundled, models, providers);

		const entries: string[] = [];
		for (const [path, content] of files) {
			const hash = await git(["hash-object", "-w", "--stdin"], { input: content });
			entries.push(`100644 ${String(hash).trim()}\t${path}\n`);
		}
		await git(["update-index", "--index-info"], { input: entries.join("") });
		const tree = String(await git(["write-tree"])).trim();
		const name = "github-actions[bot]";
		const email = "41898282+github-actions[bot]@users.noreply.github.com";
		const commit = await git(
			[
				...["commit-tree", tree, ...(published ? ["-p", published.commit] : [])],
				...["-m", `chore(catalog): publish the build of ${builtAt.slice(0, 10)}`],
				...["-m", `Signed-off-by: ${name} <${email}>`],
			],
			{
				env: {
					GIT_AUTHOR_NAME: name,
					GIT_AUTHOR_EMAIL: email,
					GIT_COMMITTER_NAME: name,
					GIT_COMMITTER_EMAIL: email,
				},
			},
		);
		// An ordinary push is refused if another run was faster, also when both create the branch.
		const isPushed = await git(["push", "--quiet", to, `${String(commit).trim()}:${branchRef}`], {
			env: token ? credentials(token) : {},
		}).then(
			() => true,
			async (error) => {
				if ((await findTip(git, to)) === published?.commit) throw error;
				return false;
			},
		);
		return isPushed ? "published" : "overtaken";
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

/** Stops a build that lost most of a provider, whatever the build says about it. */
async function requireMost(
	last: Files | undefined,
	bundled: string,
	models: ModelSpec[],
	providers: Provider[],
) {
	const now = new Set(models.map(modelKey));
	for (const { provider } of providers) {
		const path = `${provider}/models.json`;
		const content = last?.get(path) ?? (await readFile(join(bundled, path)));
		const before = (parseJson(content) as ProviderCatalog).models;
		const lost = before.filter((model) => !now.has(modelKey(model))).length;
		if (lost > before.length / 2)
			throw new Error(`${provider} would lose ${lost} of its ${before.length} models.`);
	}
}

/** Goes through the environment, since other programs can see a command line. */
const credentials = (token: string) => ({
	GIT_CONFIG_COUNT: "1",
	GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
	GIT_CONFIG_VALUE_0: `Authorization: Basic ${btoa(`x-access-token:${token}`)}`,
});

/**
 * The app shows when a model and its price were read, so these dates may not fall far behind. Only what
 * was read again counts: a build that read nothing has no newer dates.
 */
function isOld(last: Files, next: Files, providers: Provider[]) {
	const newest = (files: Files, provider: string) => {
		const { models } = parseJson(
			files.get(`${provider}/models.json`) ?? new Uint8Array(),
		) as ProviderCatalog;
		const latest = (dates: string[]) => Date.parse(dates.sort().at(-1) ?? "");
		return [
			latest(models.map(({ source }) => source.readAt)),
			latest(models.flatMap(({ price }) => price?.readAt ?? [])),
		];
	};
	return providers.some(({ provider }) => {
		const before = newest(last, provider);
		return newest(next, provider).some((date, at) => date - (before[at] ?? 0) >= oldestMs);
	});
}

/** Whether anything besides dates differs. The list of changes only follows from the rest. */
function hasChanged(last: Files, next: Files) {
	const contents = (files: Files) =>
		[...files]
			.filter(([path]) => !path.startsWith("changes/"))
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([path, content]) => [path, withoutDates(path, content)]);
	return JSON.stringify(contents(last)) !== JSON.stringify(contents(next));
}

function withoutDates(path: string, content: Uint8Array): unknown {
	if (path === "index.json") return (parseJson(content) as CatalogIndex).format;
	if (path.endsWith("/models.json"))
		return (parseJson(content) as ProviderCatalog).models.map(({ source, price, ...model }) => ({
			...model,
			source: { ...source, readAt: "" },
			price: price && { ...price, readAt: "" },
		}));
	if (path.endsWith("/evidence.json"))
		return (parseJson(content) as Evidence[]).map((row) => ({ ...row, readAt: "" }));
	return new TextDecoder("utf-8", { ignoreBOM: true }).decode(content);
}

const outcomes = {
	published: "Published the catalog.",
	unchanged: "Only dates changed, so there is nothing to publish.",
	overtaken: "Another run published first. The next run compares with its result.",
};

if (import.meta.main) {
	const [folder] = process.argv.slice(2);
	if (!folder) throw new Error("Name the folder with the built catalog.");
	const providers = trusted(await loadProviders());
	const { CATALOG_BASE: base = "", GITHUB_TOKEN: token } = process.env;
	console.log(outcomes[await publish({ folder, providers, base, token })]);
}
