import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const script = resolve(import.meta.dir, "stage-feeds.sh");
const specs = [
	"pricing-data:pricing/v1/poyo.json:poyo.json",
	"pricing-data:pricing/v1/poyo-basis.json:poyo-basis.json",
	"pricing-data-toapis:pricing/v1/toapis.json:toapis.json",
	"main:pricing/v1/poyo.json:bundled-poyo.json",
	"main:pricing/v1/toapis.json:bundled-toapis.json",
];
let sandbox: string;
let remote: string;
let local: string;
let feeds: string;

function run(cwd: string, args: string[], stdin?: string) {
	const result = Bun.spawnSync(args, {
		cwd,
		env: { PATH: process.env.PATH, HOME: sandbox, GIT_INDEX_FILE: resolve(sandbox, "index") },
		stdin: stdin === undefined ? undefined : new TextEncoder().encode(stdin),
		stdout: "pipe",
		stderr: "pipe",
	});
	return { ...result, out: result.stdout.toString(), err: result.stderr.toString() };
}

function git(cwd: string, ...args: string[]) {
	const result = run(cwd, ["git", ...args]);
	if (!result.success) throw new Error(result.err);
	return result.out.trim();
}

/** Point a branch of the remote at a commit holding exactly these files. */
function branch(name: string, files: Record<string, string>) {
	rmSync(resolve(sandbox, "index"), { force: true });
	for (const [path, content] of Object.entries(files)) {
		const id = run(remote, ["git", "hash-object", "-w", "--stdin"], content).out.trim();
		git(remote, "update-index", "--add", "--cacheinfo", `100644,${id},${path}`);
	}
	const tree = git(remote, "write-tree");
	const commit = run(
		remote,
		["git", "-c", "user.name=t", "-c", "user.email=t@example.test", "commit-tree", tree],
		"seed",
	).out.trim();
	git(remote, "update-ref", `refs/heads/${name}`, commit);
}

function stage() {
	return run(local, ["bash", script, feeds, ...specs]);
}

beforeEach(() => {
	sandbox = mkdtempSync(resolve(tmpdir(), "siluet-stage-feeds-"));
	remote = resolve(sandbox, "remote");
	local = resolve(sandbox, "local");
	feeds = resolve(sandbox, "feeds");
	git(sandbox, "init", "--bare", remote);
	git(sandbox, "init", local);
	git(local, "remote", "add", "origin", remote);
});

afterEach(() => {
	rmSync(sandbox, { recursive: true, force: true });
});

test("stages every available feed when a branch or file is absent", () => {
	branch("pricing-data", { "pricing/v1/poyo.json": "poyo\n" });
	branch("main", { "pricing/v1/poyo.json": "bundled\n" });
	const result = stage();
	expect(result.err).toBe("");
	expect(result.exitCode).toBe(0);
	expect(result.out).toContain(
		"pricing/v1/poyo-basis.json does not exist on the pricing-data branch.",
	);
	expect(result.out).toContain("The pricing-data-toapis branch does not exist.");
	expect(result.out).not.toContain("::error");
	expect(readdirSync(feeds).sort()).toEqual(["bundled-poyo.json", "poyo.json"]);
	expect(readFileSync(resolve(feeds, "poyo.json"), "utf8")).toBe("poyo\n");
	expect(readFileSync(resolve(feeds, "bundled-poyo.json"), "utf8")).toBe("bundled\n");
});

test("stages each published feed and the basis beside the PoYo feed", () => {
	branch("pricing-data", {
		"pricing/v1/LICENSE.poyo": "license\n",
		"pricing/v1/poyo.json": "poyo\n",
		"pricing/v1/poyo-basis.json": "basis\n",
	});
	branch("pricing-data-toapis", { "pricing/v1/toapis.json": "toapis\n" });
	const result = stage();
	expect(result.exitCode).toBe(0);
	expect(readdirSync(feeds).sort()).toEqual(["poyo-basis.json", "poyo.json", "toapis.json"]);
	expect(readFileSync(resolve(feeds, "poyo.json"), "utf8")).toBe("poyo\n");
	expect(readFileSync(resolve(feeds, "toapis.json"), "utf8")).toBe("toapis\n");
});

test("stages nothing from an emptied data branch", () => {
	branch("pricing-data-toapis", {});
	const result = stage();
	expect(result.out).toContain(
		"pricing/v1/toapis.json does not exist on the pricing-data-toapis branch.",
	);
	expect(readdirSync(feeds)).not.toContain("toapis.json");
});

test("reports an unreadable remote as an error, not as an absent feed", () => {
	git(local, "remote", "set-url", "origin", resolve(sandbox, "missing"));
	const result = stage();
	expect(result.exitCode).toBe(1);
	const errors = result.out.split("\n").filter((line) => line.startsWith("::error"));
	expect(errors).toEqual([
		"::error title=Pricing freshness::Could not determine whether the pricing-data branch exists.",
		"::error title=Pricing freshness::Could not determine whether the pricing-data-toapis branch exists.",
		"::error title=Pricing freshness::Could not determine whether the main branch exists.",
	]);
	expect(result.out).not.toContain("does not exist");
	expect(existsSync(feeds) ? readdirSync(feeds) : []).toEqual([]);
});
