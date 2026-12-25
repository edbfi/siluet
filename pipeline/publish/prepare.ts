/**
 * Builds the catalog for publishing and compares it with the published one.
 *
 *     PRICE_LISTS=<from prices.ts> bun pipeline/publish/prepare.ts <folder>
 *
 * It prints the commit that it compared with, as `base=<commit>`.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildProvider, loadProviders, summarize } from "../build";
import { politeGet } from "../get";
import { writeCatalog } from "../write";
import { openGit, type Published, readBranch, remote } from "./branch";
import { replay, unpack } from "./prices";

async function readPublished() {
	const { git, folder } = await openGit();
	try {
		return await readBranch(git, remote);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

async function build(out: string, published: Published | undefined, priceLists: string) {
	const replies = unpack(priceLists);
	const previous = published && (await mkdtemp(join(tmpdir(), "catalog-previous-")));
	try {
		for (const [path, content] of published?.files ?? []) {
			const file = join(previous ?? "", path);
			await mkdir(dirname(file), { recursive: true });
			await writeFile(file, content);
		}
		const now = new Date().toISOString();
		const built = await Promise.all(
			(await loadProviders()).map((entry) => {
				const token = Object.keys(replies).length ? "recorded" : undefined;
				const get = replay(replies, politeGet(entry.source.hosts));
				return buildProvider({ ...entry, token }, previous, now, get);
			}),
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
await build(out, published, process.env.PRICE_LISTS ?? "");
console.log(`base=${published?.commit ?? ""}`);
