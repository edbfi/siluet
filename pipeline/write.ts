import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	type CatalogIndex,
	catalogFormat,
	type Evidence,
	type ModelSpec,
	type ProviderCatalog,
} from "../src/lib/core/model";
import { parseJson } from "../src/lib/server/catalog/check";
import type { Changes } from "./compare";
import { sha256 } from "./fingerprint";
import type { Note } from "./source";

export type Built = {
	provider: string;
	models: ModelSpec[];
	evidence: Evidence[];
	changes: Changes;
	notes: Note[];
	license?: string;
};

type Previous = { models: ModelSpec[]; evidence: Evidence[] };

/** The last good catalog of a provider: from the first folder that has one, or empty. */
export async function readPrevious(folders: string[], provider: string): Promise<Previous> {
	const [folder, ...others] = folders;
	if (!folder) return { models: [], evidence: [] };
	const index = JSON.parse(await readFile(join(folder, "index.json"), "utf8")) as CatalogIndex;
	if (index.format !== catalogFormat || !index.files[`${provider}/models.json`])
		return readPrevious(others, provider);
	const load = async (path: string): Promise<unknown> => {
		const content = await readFile(join(folder, path));
		if (sha256(content) !== index.files[path]?.sha256)
			throw new Error(`${path} does not match its index`);
		// As the check of a published catalog reads it, so what passes there cannot fail here.
		return parseJson(content);
	};
	const { models } = (await load(`${provider}/models.json`)) as ProviderCatalog;
	const path = `${provider}/evidence.json`;
	// The copy that comes with Siluet has no evidence.
	return { models, evidence: index.files[path] ? ((await load(path)) as Evidence[]) : [] };
}

/** Writes a complete catalog into a folder. The index comes last, so it never names a missing file. */
export async function writeCatalog(folder: string, built: Built[], builtAt: string) {
	const files: CatalogIndex["files"] = {};
	const save = async (path: string, content: string) => {
		await mkdir(dirname(join(folder, path)), { recursive: true });
		await writeFile(join(folder, path), content);
	};
	const add = async (path: string, content: string) => {
		await save(path, content);
		files[path] = { sha256: sha256(content), bytes: Buffer.byteLength(content) };
	};
	for (const { provider, models, evidence, license } of built) {
		// One line each keeps the files small and shows which models a commit changes.
		await add(`${provider}/models.json`, `{"provider":"${provider}","models":${rows(models)}}\n`);
		await add(`${provider}/evidence.json`, `${rows(evidence)}\n`);
		if (license) await add(`${provider}/LICENSE`, license);
	}
	const report = built.map(({ provider, changes, notes }) => ({ provider, ...changes, notes }));
	await add(`changes/${builtAt.slice(0, 10)}.json`, lines(report));
	const index: CatalogIndex = { format: catalogFormat, builtAt, files };
	await save("index.json", lines(index));
}

const rows = (items: unknown[]) => `[\n${items.map((item) => JSON.stringify(item)).join(",\n")}\n]`;
const lines = (value: unknown) => `${JSON.stringify(value, null, "\t")}\n`;
