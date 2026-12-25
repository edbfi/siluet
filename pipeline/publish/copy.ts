/**
 * Refreshes the copy of the catalog that comes with Siluet, in `catalog/`.
 *
 *     bun pipeline/publish/copy.ts [folder]
 *
 * It takes the published catalog, or the one in a folder that `pipeline/build.ts` wrote.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CatalogIndex } from "../../src/lib/core/model";
import { readFrom } from "../../src/lib/server/catalog/catalog";
import { type ReadFile, readFiles, readIndex } from "../../src/lib/server/catalog/check";
import { openGit, readBranch, remote } from "./branch";

async function readPublished(): Promise<ReadFile> {
	const { git, folder } = await openGit();
	try {
		const published = await readBranch(git, remote);
		if (!published) throw new Error("No catalog is published yet. Name a folder with one.");
		return async (path) => {
			const content = published.files.get(path);
			if (!content) throw new Error(`${path} is missing.`);
			return content;
		};
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

/** Writes only what the app reads, with an index that names nothing else. */
export async function copy(read: ReadFile, to: string) {
	const { index } = await readIndex(read);
	const { files } = await readFiles(index, read);
	const kept = Object.entries(index.files).filter(([path]) => files.has(path));
	const small: CatalogIndex = { ...index, files: Object.fromEntries(kept) };
	files.set("index.json", Buffer.from(`${JSON.stringify(small, null, "\t")}\n`));
	await rm(to, { recursive: true, force: true });
	for (const [path, content] of files) {
		await mkdir(dirname(join(to, path)), { recursive: true });
		await writeFile(join(to, path), content);
	}
}

if (import.meta.main) {
	const [folder] = process.argv.slice(2);
	const read = folder ? readFrom(folder) : await readPublished();
	await copy(read, fileURLToPath(new URL("../../catalog", import.meta.url)));
}
