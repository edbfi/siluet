import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

// On a PR, the `changes` job in CI runs macOS and its memory budgets when a changed path matches
// BUDGETED, even a path on the skip list. Every repository module the budget harnesses load must
// do so. The classification below is the workflow's own jq program, run by jq as CI runs it.
// Only imports are traced: files a harness reads at run time (fixtures, evidence JSON) are listed in
// BUDGETED by hand, and this test can't catch a new one.
const root = resolve(import.meta.dir, "../..");
const harnesses = [
	"scripts/gallery/measure-video-save.ts",
	"scripts/gallery/measure-local-webp.ts",
	"scripts/media-cleanup/check-wav-route.ts",
	"scripts/media-cleanup/measure-wav.ts",
	"scripts/media-cleanup/measure-wav-route.ts",
	"scripts/media-cleanup/wav-budget-server.ts",
	"scripts/media-cleanup/wav-route.ts",
	"tests/browser/prepare-wav-fixture-build.ts",
	"scripts/media-cleanup/measure-mp4.ts",
	// Spawned by measure-local-webp.ts and budget.test.ts.
	"scripts/gallery/measure-save.ts",
	"src/lib/server/services/gallery/budget.test.ts",
];
// Loaded modules a skippable PR may change without macOS. Name each with its reason.
const exempt: string[] = [];

async function classifyStep() {
	const workflow = Bun.YAML.parse(
		await Bun.file(join(root, ".github/workflows/ci.yml")).text(),
	) as {
		jobs: { changes: { steps: { id?: string; env?: Record<string, string> }[] } };
	};
	const env = workflow.jobs.changes.steps.find((step) => step.id === "classify")?.env ?? {};
	const { SKIPPABLE, BUDGETED, CLASSIFY } = env;
	if (!SKIPPABLE || !BUDGETED || !CLASSIFY) {
		throw new Error("ci.yml has no changes.classify SKIPPABLE, BUDGETED and CLASSIFY");
	}
	return { SKIPPABLE, BUDGETED, CLASSIFY };
}

// The verdict line CI reads, "<macos> <budgets>", for a PR whose diffs both list only `path`.
function verdict(step: Awaited<ReturnType<typeof classifyStep>>, names: string, path: string) {
	writeFileSync(names, `${path}\0`);
	const jq = Bun.spawnSync([
		"jq",
		"-nr",
		"--rawfile",
		"merge",
		names,
		"--rawfile",
		"own",
		names,
		"--arg",
		"skippable",
		step.SKIPPABLE,
		"--arg",
		"budgeted",
		step.BUDGETED,
		step.CLASSIFY,
	]);
	if (!jq.success) throw new Error(jq.stderr.toString());
	return jq.stdout.toString().split("\n")[0];
}

test("every repository module the macOS budget harnesses load runs macOS and its budgets", async () => {
	const step = await classifyStep();
	const build = await Bun.build({
		entrypoints: harnesses.map((path) => join(root, path)),
		target: "bun",
		packages: "external",
		metafile: true,
		throw: false,
	});
	expect(build.logs.map(String)).toEqual([]);
	expect(build.success).toBe(true);
	const inputs = Object.keys(build.metafile?.inputs ?? {})
		.map((path) => relative(root, resolve(path)))
		.filter((path) => !path.startsWith("..") && !path.split("/").includes("node_modules"));
	expect(inputs).toEqual(expect.arrayContaining(harnesses));
	expect(inputs.filter((path) => !existsSync(join(root, path)))).toEqual([]);
	const scratch = mkdtempSync(join(tmpdir(), "macos-budget-paths-"));
	try {
		const names = join(scratch, "names");
		const missed = inputs
			.filter((path) => !exempt.includes(path) && verdict(step, names, path) !== "true true")
			.sort();
		expect(missed).toEqual([]);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});
