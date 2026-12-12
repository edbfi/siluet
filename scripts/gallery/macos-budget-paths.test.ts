import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

// Use the workflow's jq classifier for every repository import the budget and qualification
// entry points load. List spawned/preloaded code and runtime data alongside the imports, since
// Bun's metafile cannot see those paths or SvelteKit's build-time route discovery.
const root = resolve(import.meta.dir, "../..");
const budgets = [
	"scripts/gallery/measure-video-save.ts",
	"scripts/gallery/measure-positioned-save.ts",
	"scripts/gallery/measure-local-webp.ts",
	"scripts/gallery/measure-bria-gif.ts",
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
const qualification = [
	"scripts/gallery/measure-text-frame-verifier.ts",
	"tests/browser/prepare-text-frame-build.ts",
	// The qualification builder spawns the catalog generator in a separate process.
	"scripts/media-catalog/derive.ts",
	"tests/browser/text-frame-save.spec.ts",
	"tests/browser/text-frame-refusal.spec.ts",
	"tests/browser/text-frame-delivery.spec.ts",
	// Forked or preloaded by built-studio.ts, provider-connections.ts and text-frame-studio.ts.
	"scripts/start.ts",
	"tests/browser/launcher-control.ts",
	"tests/fixtures/provider-fetch.ts",
	"tests/fixtures/peak-server-rss.ts",
	"playwright.config.ts",
	"vite.config.ts",
	"panda.config.ts",
];

async function classifyStep() {
	const workflow = Bun.YAML.parse(
		await Bun.file(join(root, ".github/workflows/ci.yml")).text(),
	) as {
		jobs: { changes: { steps: { id?: string; env?: Record<string, string> }[] } };
	};
	const env = workflow.jobs.changes.steps.find((step) => step.id === "classify")?.env ?? {};
	const { SKIPPABLE, BUDGETED, TEXT_FRAMES, CLASSIFY } = env;
	if (!SKIPPABLE || !BUDGETED || !TEXT_FRAMES || !CLASSIFY) {
		throw new Error("ci.yml is missing changes.classify patterns or program");
	}
	return { SKIPPABLE, BUDGETED, TEXT_FRAMES, CLASSIFY };
}

type PathDecision = { name: string; macos: boolean; budgets: boolean; text_frames: boolean };

function classify(step: Awaited<ReturnType<typeof classifyStep>>, names: string, paths: string[]) {
	writeFileSync(names, paths.join("\u0000"));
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
		"--arg",
		"text_frames",
		step.TEXT_FRAMES,
		step.CLASSIFY,
	]);
	if (!jq.success) throw new Error(jq.stderr.toString());
	const [verdict, ...details] = jq.stdout.toString().trimEnd().split("\n");
	return { verdict, details: details.map((detail) => JSON.parse(detail) as PathDecision) };
}

test.each([
	{ name: "macOS budgets", harnesses: budgets, flag: "budgets" as const },
	{ name: "G14c qualification", harnesses: qualification, flag: "text_frames" as const },
])(
	"every repository import runs $name",
	async ({ harnesses, flag }) => {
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
			const { details } = classify(step, join(scratch, "names"), inputs);
			expect(details.map(({ name }) => name).sort()).toEqual(inputs.sort());
			expect(details.filter((path) => !path.macos || !path[flag])).toEqual([]);
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	},
	30_000,
);

test("runtime and build inputs select G14c while unrelated changes keep the D8 skips", async () => {
	const step = await classifyStep();
	const scratch = mkdtempSync(join(tmpdir(), "macos-budget-paths-"));
	try {
		const names = join(scratch, "names");
		const required = classify(step, names, [
			"scripts/ci/qualify-text-frames.sh",
			"pricing/v1/poyo-basis.json",
			"pricing/v1/toapis.json",
			"src/hooks.server.ts",
			"src/lib/components/video-studio/DerivedVideoFields.svelte",
			"src/routes/gallery/[jobId]/media/+server.ts",
			"src/lib/shared/media-catalog/poyo-picker.json",
			"src/lib/server/providers/poyo/video-queue.json",
			"src/lib/shared/video-studio/derived-video.ts",
			"src/lib/server/services/queue/derived-video.ts",
			"tests/fixtures/video/text-frames/2206x946-24.mp4",
			"static/icon.svg",
		]);
		expect(required.verdict).toBe("true true true");
		expect(required.details.filter(({ macos, text_frames }) => !macos || !text_frames)).toEqual([]);

		const docsAndTools = [
			"docs/SPEC-catalog-engine.md",
			"tasks/todo.md",
			"README.md",
			"design/workspace/README.md",
			"scripts/media-catalog/drift.test.ts",
			"src/lib/shared/media-catalog/poyo-rows.json",
			"scripts/pricing/refresh.test.ts",
		];
		expect(classify(step, names, docsAndTools).verdict).toBe("false false false");
		expect(
			classify(step, names, [...docsAndTools, "tests/browser/key-persistence.spec.ts"]).verdict,
		).toBe("true false false");
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});
