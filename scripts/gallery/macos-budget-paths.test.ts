import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";

// The `changes` job in CI runs the macOS memory budgets on a PR only when a changed path matches
// BUDGETED. Every repository module the budget harnesses load must match it.
const root = resolve(import.meta.dir, "../..");
const harnesses = [
	"scripts/gallery/measure-video-save.ts",
	"scripts/gallery/measure-bria-webp.ts",
	// Spawned by measure-bria-webp.ts and budget.test.ts.
	"scripts/gallery/measure-save.ts",
	"src/lib/server/services/gallery/budget.test.ts",
];

async function budgetedPattern() {
	const workflow = Bun.YAML.parse(
		await Bun.file(join(root, ".github/workflows/ci.yml")).text(),
	) as {
		jobs: { changes: { steps: { id?: string; env?: Record<string, string> }[] } };
	};
	const pattern = workflow.jobs.changes.steps.find((step) => step.id === "classify")?.env?.BUDGETED;
	if (typeof pattern !== "string") throw new Error("ci.yml has no changes.classify BUDGETED");
	// jq's Oniguruma anchors the whole string with \A and \z; JavaScript does with ^ and $.
	return new RegExp(pattern.replaceAll("\\A", "^").replaceAll("\\z", "$"));
}

test("every repository module the macOS budget harnesses load is on the budget list", async () => {
	const budgeted = await budgetedPattern();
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
	expect(inputs.filter((path) => !budgeted.test(path)).sort()).toEqual([]);
});
