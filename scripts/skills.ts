import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const source = "addyosmani/agent-skills";
const file = "skills-lock.json";
const names = [
	"api-and-interface-design",
	"code-review-and-quality",
	"context-engineering",
	"debugging-and-error-recovery",
	"documentation-and-adrs",
	"frontend-ui-engineering",
	"git-workflow-and-versioning",
	"incremental-implementation",
	"planning-and-task-breakdown",
	"security-and-hardening",
	"source-driven-development",
	"spec-driven-development",
	"test-driven-development",
];
const paths = names.flatMap((name) => [`.agents/skills/${name}`, `.claude/skills/${name}`]);
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

type Pin = {
	ref: string;
	commit: string;
	computedHash: string;
	source: string;
	sourceType: string;
	skillPath: string;
};

function parse(text: string) {
	const lock: { version: number; skills: Record<string, Pin> } = JSON.parse(text);
	assert.equal(lock.version, 2);
	assert.deepEqual(Object.keys(lock.skills).sort(), names, "Unexpected workflow skill selection");
	const { ref, commit } = lock.skills[names[0]];
	assert.match(ref, stable);
	assert.match(commit, /^[a-f0-9]{40}$/);
	for (const [name, pin] of Object.entries(lock.skills)) {
		assert.match(pin.computedHash, /^[a-f0-9]{64}$/);
		assert.deepEqual(
			pin,
			{
				source,
				sourceType: "github",
				ref,
				commit,
				skillPath: `skills/${name}/SKILL.md`,
				computedHash: pin.computedHash,
			},
			`Invalid workflow skill pin for ${name}`,
		);
	}
	return { lock, ref, commit };
}

function git(...args: string[]) {
	return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function validate() {
	assert(lstatSync(file).isFile(), `Expected a regular ${file}`);
	const ignored = git("-c", "core.excludesFile=/dev/null", "check-ignore", "-v", ...paths);
	assert.deepEqual(
		ignored.split("\n").map((line) => line.replace(/^\.gitignore:\d+:/, "")),
		paths.map((path) => `/${path}\t${path}`),
		"Use exact root .gitignore rules for all workflow skills and Claude links",
	);
	const text = readFileSync(file, "utf8");
	return { text, ...parse(text) };
}

async function latest(current: ReturnType<typeof validate>) {
	const response = await fetch(`https://api.github.com/repos/${source}/releases/latest`);
	assert(response.ok, `Could not read the latest release (HTTP ${response.status})`);
	const release = (await response.json()) as {
		tag_name: string;
		draft: boolean;
		prerelease: boolean;
	};
	const ref = release.tag_name;
	assert.match(ref, stable);
	assert(
		release.draft === false &&
			release.prerelease === false &&
			Bun.semver.order(ref, current.ref) >= 0,
		"Expected a stable release at least as recent as the lock",
	);
	// Annotated tags have a separate peeled commit, printed with a ^{} suffix.
	const refs = [current.ref, ref].flatMap((tag) => [`refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
	const tags = new Map(
		git("ls-remote", "--tags", `https://github.com/${source}.git`, ...refs)
			.split("\n")
			.map((line) => {
				const [sha, key] = line.split("\t");
				return [key, sha] as const;
			}),
	);
	const resolve = (tag: string) => tags.get(`refs/tags/${tag}^{}`) ?? tags.get(`refs/tags/${tag}`);
	assert.equal(resolve(current.ref), current.commit, `Moved or missing tag ${current.ref}`);
	const commit = resolve(ref);
	assert(commit, `Missing release tag ${ref}`);
	return { ref, commit };
}

function skills(tmp: string, dir: string, ...args: string[]) {
	const cwd = join(tmp, dir);
	mkdirSync(cwd, { recursive: true });
	// Do not let a parent Git invocation redirect the CLI's scratch clones.
	const env: NodeJS.ProcessEnv = {
		...process.env,
		XDG_STATE_HOME: join(tmp, "state"),
		DO_NOT_TRACK: "1",
		GH_HOST: undefined,
	};
	for (const key of git("rev-parse", "--local-env-vars").split("\n")) env[key] = undefined;
	const result = Bun.spawnSync(
		["bunx", "--bun", "skills@1.10.1", ...args, "-a", "codex", "claude-code"],
		{ cwd, env, stdin: "ignore" },
	);
	if (!result.success) {
		const detail = result.stderr.toString().trim() || result.stdout.toString().trim();
		throw new Error(detail || "Project skills CLI failed");
	}
	const text = readFileSync(join(cwd, file), "utf8");
	for (const root of [".agents/skills", ".claude/skills"]) {
		assert.deepEqual(readdirSync(join(cwd, root)).sort(), names, `Unexpected installs in ${root}`);
	}
	for (const name of names) {
		assert(lstatSync(join(cwd, ".agents/skills", name)).isDirectory());
		assert(lstatSync(join(cwd, ".agents/skills", name, "SKILL.md")).isFile());
		assert.equal(readlinkSync(join(cwd, ".claude/skills", name)), `../../.agents/skills/${name}`);
	}
	return text;
}

function restore(tmp: string, dir: string, text: string) {
	mkdirSync(join(tmp, dir));
	writeFileSync(join(tmp, dir, file), text);
	assert.equal(
		skills(tmp, dir, "install", "--frozen-lockfile"),
		text,
		"Frozen install changed the lock",
	);
}

function diff(tmp: string, path: string) {
	const flags = ["--no-index", "--no-ext-diff", "--no-textconv", "--stat", "--patch"];
	const code = Bun.spawnSync(
		["git", "--no-pager", "diff", ...flags, `old/${path}`, `new/${path}`],
		{
			cwd: tmp,
			stdout: "inherit",
			stderr: "inherit",
		},
	).exitCode;
	assert(code === 0 || code === 1, `Could not compare ${path}`);
}

function clean(text: string) {
	assert(
		!git("status", "--porcelain", "--", file) && validate().text === text,
		`Resolve edits to ${file} before updating`,
	);
}

function compare(path: string, expected: string) {
	const actual = lstatSync(path);
	const wanted = lstatSync(expected);
	const message = `Unexpected contents or local edits in ${path}`;
	assert.equal(actual.mode, wanted.mode, message);
	if (wanted.isSymbolicLink()) {
		assert(actual.isSymbolicLink() && readlinkSync(path) === readlinkSync(expected), message);
	} else if (wanted.isDirectory()) {
		assert(actual.isDirectory(), message);
		const entries = readdirSync(path).sort();
		assert.deepEqual(entries, readdirSync(expected).sort(), message);
		for (const entry of entries) compare(join(path, entry), join(expected, entry));
	} else {
		assert(actual.isFile() && readFileSync(path).equals(readFileSync(expected)), message);
	}
}

function checkTargets(tmp: string) {
	for (const parent of [".agents", ".agents/skills", ".claude", ".claude/skills"]) {
		const stat = lstatSync(parent, { throwIfNoEntry: false });
		assert(!stat || stat.isDirectory(), `Unexpected link or file at ${parent}`);
	}
	for (const path of paths) {
		if (lstatSync(path, { throwIfNoEntry: false })) compare(path, join(tmp, "old", path));
	}
}

// Stage on the checkout's filesystem so replacement and rollback both use rename.
function apply(tmp: string, text: string) {
	const workspace = mkdtempSync(".skills-update-");
	const undo: (() => void)[] = [];
	try {
		for (const path of [...paths, file]) {
			const ready = join(workspace, "new", path);
			mkdirSync(dirname(ready), { recursive: true });
			cpSync(join(tmp, "new", path), ready, { recursive: true, verbatimSymlinks: true });
		}
		clean(text);
		checkTargets(tmp);
		const lockMode = lstatSync(file).mode & 0o7777;
		chmodSync(join(tmp, "new", file), lockMode);
		chmodSync(join(workspace, "new", file), lockMode);
		for (const path of [...paths, file]) {
			const backup = join(workspace, "old", path);
			const ready = join(workspace, "new", path);
			mkdirSync(dirname(path), { recursive: true });
			if (lstatSync(path, { throwIfNoEntry: false })) {
				mkdirSync(dirname(backup), { recursive: true });
				renameSync(path, backup);
				undo.push(() => renameSync(backup, path));
			}
			renameSync(ready, path);
			undo.push(() => renameSync(path, ready));
			compare(path, join(tmp, "new", path));
		}
	} catch (error) {
		// If recovery fails, leave the original files in the backup directory.
		for (const restore of undo.reverse()) restore();
		rmSync(workspace, { recursive: true });
		throw error;
	}
	rmSync(workspace, { recursive: true });
}

async function main() {
	const args = process.argv.slice(2);
	assert(
		args.length <= 1 && (!args.length || ["--check", "--offline"].includes(args[0])),
		"Usage: just skills-update [--check]",
	);
	const current = validate();
	if (args[0] === "--offline") return 0;
	clean(current.text);
	const { ref, commit } = await latest(current);
	console.log("Impeccable is managed separately.");
	if (ref === current.ref) {
		console.log(`${names.length} workflow skills already pinned to ${ref}.`);
		return 0;
	}
	console.log(
		`Checking the ${names.length} selected skills at ${ref} against the frozen ${current.ref} install…`,
	);
	const tmp = mkdtempSync(join(tmpdir(), "siluet-skills-"));
	try {
		const next = parse(
			skills(tmp, "candidate", "add", `${source}#${ref}`, "-s", ...names, "-y", "--json"),
		);
		assert(next.ref === ref && next.commit === commit, "Release tag and staged skills disagree");
		// Keep the lock's original ordering even though the CLI sorts keys.
		for (const name of names) Object.assign(current.lock.skills[name], next.lock.skills[name]);
		const proposed = `${JSON.stringify(current.lock, null, 2)}\n`;
		restore(tmp, "old", current.text);
		restore(tmp, "new", proposed);
		compare(join(tmp, "candidate", ".agents/skills"), join(tmp, "new", ".agents/skills"));
		console.log(
			`${current.ref} → ${ref}  https://github.com/${source}/compare/${current.ref}...${ref}`,
		);
		diff(tmp, file);
		diff(tmp, ".agents/skills");
		checkTargets(tmp);
		if (args[0] === "--check" || !process.stdin.isTTY || !process.stdout.isTTY) return 1;
		if (!/^y(es)?$/i.test(prompt("Apply these workflow skills? [y/N]") ?? "")) return 0;
		apply(tmp, current.text);
		console.log(`Updated ${names.length} workflow skills. Review and commit ${file}.`);
		return 0;
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	try {
		process.exitCode = await main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 2;
	}
}
