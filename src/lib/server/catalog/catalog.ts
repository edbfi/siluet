import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Driver } from "../../core/driver";
import type { ModelSpec } from "../../core/model";
import { readBounded } from "../http/read-bounded";
import { NewerFormatError, type ReadFile, readFiles, readIndex } from "./check";

/** Where the daily build publishes. It is fixed, so nothing can point Siluet at another catalog. */
export const repository = "edbfi/siluet";
export const branch = "catalog";

const isCommit = (name: string) => /^[0-9a-f]{40}$/.test(name);

type Loaded = { models: ModelSpec[]; builtAt: string; commit?: string };

export type Refreshed =
	{ result: "updated" | "unchanged" | "needs-update" } | { result: "failed"; reason: string };

type Options = {
	/** Only models that one of these can send are used. */
	drivers: readonly Pick<Driver, "id" | "operations">[];
	/** Siluet's own folder for saved catalogs. Each one is in a folder named after its commit. */
	folder: string;
	/** The copy that came with Siluet. */
	bundled: string;
	fetch: (url: string, init: RequestInit) => Promise<Response>;
	/** For a whole update. */
	timeoutMs?: number;
};

/**
 * The newest catalog on this computer. It never waits for the network: call `refresh` afterwards.
 * Every text in a catalog comes from a provider, so never show it as HTML.
 */
export async function openCatalog({
	drivers,
	folder,
	bundled,
	fetch,
	timeoutMs = 120_000,
}: Options) {
	const saved = (await readdir(folder).catch(() => [])).filter(isCommit);
	const found = await Promise.all([
		...saved.map((commit) => load(join(folder, commit), drivers, commit)),
		load(bundled, drivers),
	]);
	const [newest] = found
		.filter((catalog) => catalog !== undefined)
		.sort((a, b) => (a.builtAt < b.builtAt ? 1 : a.builtAt > b.builtAt ? -1 : 0));
	if (!newest) throw new Error("Siluet's model catalog is missing or damaged. Reinstall Siluet.");
	let current = newest;
	let needsUpdate = false;
	let running: Promise<Refreshed> | undefined;

	async function update(): Promise<Refreshed> {
		const get = download(fetch, AbortSignal.timeout(timeoutMs));
		const answer = await get(`https://api.github.com/repos/${repository}/commits/${branch}`, 100, {
			accept: "application/vnd.github.sha",
		});
		const commit = new TextDecoder().decode(answer).trim();
		if (!isCommit(commit)) throw new Error("GitHub did not name a commit.");
		if (commit !== current.commit) {
			const read: ReadFile = (path, limit) =>
				get(`https://raw.githubusercontent.com/${repository}/${commit}/${path}`, limit);
			const { bytes, index } = await readIndex(read);
			if (index.builtAt > current.builtAt) {
				const { files, models } = await readFiles(index, read);
				const supported = onlySupported(models, drivers);
				await save(folder, commit, files.set("index.json", bytes));
				current = { models: supported, builtAt: index.builtAt, commit };
				needsUpdate = false;
				return { result: "updated" };
			}
		}
		needsUpdate = false;
		return { result: "unchanged" };
	}

	return {
		get models() {
			return current.models;
		},
		/** When the catalog was built, as an ISO date. */
		get builtAt() {
			return current.builtAt;
		},
		/** The published catalog needs a newer Siluet, so this one no longer changes. */
		get needsUpdate() {
			return needsUpdate;
		},
		/** Gets a newer catalog if there is one. It never throws. A failure keeps the current one. */
		refresh(): Promise<Refreshed> {
			running ??= update()
				.catch((error: Error): Refreshed => {
					if (!(error instanceof NewerFormatError))
						return { result: "failed", reason: error.message };
					needsUpdate = true;
					return { result: "needs-update" };
				})
				.finally(() => {
					running = undefined;
				});
			return running;
		},
	};
}

export const readFrom =
	(folder: string): ReadFile =>
	async (path, limit) => {
		const { size } = await stat(join(folder, path));
		if (size > limit) throw new Error(`${path} is too large.`);
		return readFile(join(folder, path));
	};

async function load(
	folder: string,
	drivers: Options["drivers"],
	commit?: string,
): Promise<Loaded | undefined> {
	try {
		const { index } = await readIndex(readFrom(folder));
		const { models } = await readFiles(index, readFrom(folder));
		return { models: onlySupported(models, drivers), builtAt: index.builtAt, commit };
	} catch {
		return undefined;
	}
}

/** The published catalog may describe requests that this Siluet cannot send yet. */
function onlySupported(models: ModelSpec[], drivers: Options["drivers"]) {
	const supported = models.filter(({ provider, operation }) => {
		const operations = drivers.find(({ id }) => id === provider)?.operations ?? {};
		return Object.keys(operations).some((name) => {
			const [start = "", end] = name.split(/\{\w+\}/);
			return end === undefined
				? operation === name
				: operation.startsWith(start) && operation.endsWith(end);
		});
	});
	if (!supported.length) throw new Error("The catalog has no model that this Siluet can use.");
	return supported;
}

const download =
	(fetch: Options["fetch"], signal: AbortSignal) =>
	async (url: string, limit: number, headers: Record<string, string> = {}) => {
		const response = await fetch(url, {
			// GitHub wants a name. This one is the same for everyone.
			headers: { "user-agent": "siluet", ...headers },
			credentials: "omit",
			redirect: "error",
			signal,
		});
		if (!response.ok) throw new Error(`GitHub answered with HTTP ${response.status}.`);
		return response.body ? readBounded(response.body, limit, undefined, signal) : new Uint8Array();
	};

/** A catalog appears under its commit only when it is complete. The hashes reveal a damaged file. */
async function save(folder: string, commit: string, files: Map<string, Uint8Array>) {
	const partial = join(folder, "partial");
	await rm(partial, { recursive: true, force: true });
	for (const [path, content] of files) {
		await mkdir(dirname(join(partial, path)), { recursive: true, mode: 0o700 });
		await writeFile(join(partial, path), content, { mode: 0o600 });
	}
	await rm(join(folder, commit), { recursive: true, force: true });
	await rename(partial, join(folder, commit));
	for (const name of await readdir(folder))
		if (isCommit(name) && name !== commit)
			await rm(join(folder, name), { recursive: true, force: true });
}
