/**
 * Builds the catalog for publishing and compares it with the published one.
 *
 *     bun pipeline/publish/prepare.ts <folder>
 *
 * It prints the commit that was published when it started, as `base=<commit>`.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildAll, summarize } from "../build";
import { type Entry, loadProviders } from "../providers";
import type { Get } from "../source";
import { writeCatalog } from "../write";
import { bundledCopy, openGit, readBranch, remote } from "./branch";
import { findLast } from "./last";
import { trusted } from "./receive";

type Options = {
	out: string;
	entries: Entry[];
	bundled?: string;
	from?: string;
	now?: string;
	get?: Get;
};

/** Returns the commit that was published when it started, or nothing before the first run. */
export async function prepare({
	out,
	entries,
	bundled = bundledCopy,
	from = remote,
	now = new Date().toISOString(),
	get,
}: Options) {
	const { git, folder: work } = await openGit();
	const previous = await mkdtemp(join(tmpdir(), "catalog-previous-"));
	try {
		const published = await readBranch(git, from);
		const last = published && (await findLast(git, from, published, trusted(entries)));
		for (const [path, content] of last?.files ?? []) {
			const file = join(previous, path);
			await mkdir(dirname(file), { recursive: true });
			await writeFile(file, content);
		}
		const all = await buildAll(entries, last ? [previous, bundled] : [bundled], now, get);
		const built = all.map((result) => {
			const damage = last?.notes.filter(({ subject }) => subject === result.provider) ?? [];
			return { ...result, notes: [...damage, ...result.notes] };
		});
		await writeCatalog(out, built, now);
		for (const result of built) console.error(JSON.stringify(summarize(result), null, 2));
		return published?.commit;
	} finally {
		await rm(previous, { recursive: true, force: true });
		await rm(work, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const [out] = process.argv.slice(2);
	if (!out) throw new Error("Name the output folder.");
	console.log(`base=${(await prepare({ out, entries: await loadProviders() })) ?? ""}`);
}
