import { expect, test } from "bun:test";

const workflow = Bun.YAML.parse(
	await Bun.file(new URL("../../.github/workflows/ci.yml", import.meta.url)).text(),
) as {
	jobs: { "ci-ok": { needs: string[]; steps: { name?: string; run: string }[] } };
};
const gate = workflow.jobs["ci-ok"];

type Result = "success" | "failure" | "cancelled" | "abandoned" | "skipped";
type Needs = Record<string, { result: Result; outputs?: Record<string, string> }>;

function needs(macos = "true", budgets = "true", textFrames = "true"): Needs {
	return {
		changes: {
			result: "success",
			outputs: { macos, macos_budgets: budgets, text_frames: textFrames },
		},
		checks: { result: "success" },
		smoke: { result: "success", outputs: { job_total: "6" } },
		macos: { result: macos === "false" ? "skipped" : "success" },
		"media-cleanup": { result: "success", outputs: { job_total: "2" } },
		"text-frame-qualification": { result: textFrames === "false" ? "skipped" : "success" },
	};
}

const macosName = "macOS (darwin)";
const x64Name = "G14c text frames (ubuntu-24.04)";
const arm64Name = "G14c text frames (ubuntu-24.04-arm)";

function jobs(qualify = true, macos = qualify) {
	const names = [
		...["chromium", "firefox"].flatMap((browser) =>
			["shard-1", "shard-2", "gallery"].map((lane) => `Smoke (${browser}, ${lane})`),
		),
		"Media cleanup (ubuntu-24.04)",
		"Media cleanup (ubuntu-24.04-arm)",
		...(macos ? [macosName] : []),
		...(qualify ? [x64Name, arm64Name] : []),
	];
	return names.map((name) => ({ name, conclusion: "success", run_attempt: 1 }));
}

function runStep(name: string, prerequisites: Needs, hosted = jobs(), apiStatus = 0) {
	const step = gate.steps.find((entry) => entry.name === name);
	if (!step) throw new Error(`Missing CI step ${name}`);
	return Bun.spawnSync({
		cmd: [
			"bash",
			"-e",
			"-o",
			"pipefail",
			"-c",
			`gh() { printf '%s\\n' "$MOCK_JOBS"; return "$MOCK_API_STATUS"; }
${step.run}`,
		],
		env: {
			...process.env,
			NEEDS: JSON.stringify(prerequisites),
			MOCK_JOBS: JSON.stringify({ jobs: hosted }),
			MOCK_API_STATUS: String(apiStatus),
		},
	}).success;
}

const checkNeeds = "Check prerequisite results";
const checkHosted = "Verify every required hosted job completed successfully";

test("ci-ok permits only planned skips and keeps the independent Linux checks required", () => {
	const skipped = needs("false", "false", "false");
	expect(gate.needs.toSorted()).toEqual(Object.keys(skipped).sort());
	expect(runStep(checkNeeds, skipped)).toBe(true);
	expect(runStep(checkHosted, skipped, jobs(false))).toBe(true);

	const nativeOnly = needs("true", "false", "false");
	expect(runStep(checkNeeds, nativeOnly)).toBe(true);
	expect(runStep(checkHosted, nativeOnly, jobs(false, true))).toBe(true);

	for (const job of ["checks", "smoke", "media-cleanup"]) {
		const prerequisites = { ...skipped, [job]: { result: "skipped" } } as Needs;
		expect(runStep(checkNeeds, prerequisites)).toBe(false);
	}
	expect(runStep(checkHosted, skipped, jobs(false).slice(1))).toBe(false);
});

test("ci-ok requires successful classification and the jobs it selects", () => {
	expect(runStep(checkNeeds, needs())).toBe(true);
	expect(runStep(checkNeeds, needs("true", "false", "true"))).toBe(true);
	for (const invalid of [
		{},
		{ ...needs(), changes: { result: "success", outputs: { macos: "true" } } },
		{ ...needs(), changes: { ...needs().changes, result: "failure" } },
		{ ...needs(), macos: { result: "skipped" } },
		{ ...needs(), macos: { result: "cancelled" } },
		{ ...needs(), macos: { result: "abandoned" } },
		{ ...needs(), "text-frame-qualification": { result: "skipped" } },
		{ ...needs(), "text-frame-qualification": { result: "failure" } },
		needs("false", "false", "true"),
		needs("false", "true", "false"),
	] as Needs[])
		expect(runStep(checkNeeds, invalid)).toBe(false);
});

test("ci-ok checks actual qualification runners and lets a successful retry replace a cancellation", () => {
	const required = needs();
	const passed = jobs();
	expect(runStep(checkHosted, required, passed)).toBe(true);
	for (const name of [macosName, x64Name, arm64Name]) {
		expect(
			runStep(
				checkHosted,
				required,
				passed.filter((job) => job.name !== name),
			),
		).toBe(false);
		for (const conclusion of ["failure", "cancelled", "skipped"]) {
			const failed = passed.map((job) => (job.name === name ? { ...job, conclusion } : job));
			expect(runStep(checkHosted, required, failed)).toBe(false);
			expect(
				runStep(checkHosted, required, [
					...failed,
					{ name, conclusion: "success", run_attempt: 2 },
				]),
			).toBe(true);
		}
	}
	expect(runStep(checkHosted, required, passed, 1)).toBe(false);
});
