/**
 * Builds the catalog for publishing and compares it with the published one.
 *
 *     bun pipeline/publish/prepare.ts <folder>
 *
 * It prints the commit that it compared with, as `base=<commit>`.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildAll, loadProviders, summarize } from "../build";
import { writeCatalog } from "../write";
import { bundledCopy, openGit, type Published, readBranch, remote } from "./branch";

async function readPublished() {
	const { git, folder } = await openGit();
	try {
		return await readBranch(git, remote);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

async function build(out: string, published: Published | undefined) {
	const previous = published && (await mkdtemp(join(tmpdir(), "catalog-previous-")));
	try {
		for (const [path, content] of published?.files ?? []) {
			const file = join(previous ?? "", path);
			await mkdir(dirname(file), { recursive: true });
			await writeFile(file, content);
		}
		const now = new Date().toISOString();
		const built = await buildAll(
			await loadProviders(),
			previous ? [previous, bundledCopy] : [bundledCopy],
			now,
		);
		await writeCatalog(out, built, now);
		for (const result of built) console.error(JSON.stringify(summarize(result), null, 2));
	} finally {
		if (previous) await rm(previous, { recursive: true, force: true });
	}
}

const [out] = process.argv.slice(2);
if (!out) throw new Error("Name the output folder.");
const published = await readPublished();
await build(out, published);
console.log(`base=${published?.commit ?? ""}`);
