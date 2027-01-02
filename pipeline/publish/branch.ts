import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { branch, repository } from "../../src/lib/server/catalog/published";

export const remote = `https://github.com/${repository}.git`;
/** The copy of the catalog that comes with Siluet. It has every provider, published yet or not. */
export const bundledCopy = fileURLToPath(new URL("../../catalog", import.meta.url));
export const branchRef = `refs/heads/${branch}`;

/** Path and content of each file in a catalog. */
export type Files = Map<string, Uint8Array>;
export type Published = { commit: string; files: Files };

export type Git = (
	args: string[],
	options?: { input?: string | Uint8Array; env?: Record<string, string> },
) => Promise<Buffer>;

/** Git in an empty repository of its own, without the user's settings, hooks or credentials. */
export async function openGit(): Promise<{ git: Git; folder: string }> {
	const folder = await mkdtemp(join(tmpdir(), "catalog-git-"));
	const git: Git = async (args, { input, env } = {}) => {
		const child = Bun.spawn(["git", "-c", "core.hooksPath=/dev/null", ...args], {
			cwd: folder,
			env: {
				PATH: process.env.PATH,
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_TERMINAL_PROMPT: "0",
				LC_ALL: "C",
				...env,
			},
			stdin: input === undefined ? "ignore" : Buffer.from(input),
			stderr: "pipe",
		});
		const [output, problem, code] = await Promise.all([
			new Response(child.stdout).arrayBuffer(),
			new Response(child.stderr).text(),
			child.exited,
		]);
		if (code) throw new Error(`git ${args[0]} failed: ${problem.trim()}`);
		return Buffer.from(output);
	};
	await git(["init", "--quiet", "--bare"]);
	return { git, folder };
}

/** The commit that the catalog branch is at, or nothing before the first run. */
export async function findTip(git: Git, from: string) {
	const [line] = String(await git(["ls-remote", "--refs", from, branchRef])).split("\n");
	return line?.split("\t")[0] || undefined;
}

export async function readBranch(git: Git, from: string): Promise<Published | undefined> {
	if (!(await findTip(git, from))) return undefined;
	await git(["fetch", "--quiet", "--no-tags", "--depth=1", from, branchRef]);
	const commit = String(await git(["rev-parse", "FETCH_HEAD"])).trim();
	return { commit, files: await readCommit(git, commit) };
}

/** The files of a commit. A link to another repository counts as empty. */
export async function readCommit(git: Git, commit: string) {
	const files: Files = new Map();
	const tree = String(await git(["ls-tree", "-r", "-z", commit]));
	for (const [, type, hash = "", path = ""] of tree.matchAll(/\d+ (\w+) (\w+)\t([^\0]+)\0/g))
		files.set(path, type === "blob" ? await git(["cat-file", "blob", hash]) : new Uint8Array());
	return files;
}

/**
 * The earlier commits that changed the index, as each build does, newest first. It gets the whole
 * history, which is small. The rest is skipped, since the branch may hold the history of other files.
 */
export async function listEarlier(git: Git, from: string, commit: string) {
	await git(["fetch", "--quiet", "--no-tags", "--depth=2147483647", from, branchRef]);
	return String(await git(["rev-list", "--full-history", commit, "--", "index.json"]))
		.split("\n")
		.filter((earlier) => earlier && earlier !== commit);
}

/** The catalog that users have now, or nothing before the first run. */
export async function readPublished() {
	const { git, folder } = await openGit();
	try {
		return await readBranch(git, remote);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}
