import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { branch, repository } from "../../src/lib/server/catalog/catalog";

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
	const files: Files = new Map();
	const paths = String(await git(["ls-tree", "-r", "-z", "--name-only", commit]));
	for (const path of paths.split("\0").filter(Boolean))
		files.set(path, await git(["cat-file", "blob", `${commit}:${path}`]));
	return { commit, files };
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
