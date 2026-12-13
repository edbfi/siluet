// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from "bun:test";

type MatrixJob<T> = { name: string; strategy: { matrix: T } };
const workflow = Bun.YAML.parse(
	await Bun.file(new URL("../../.github/workflows/ci.yml", import.meta.url)).text(),
) as {
	jobs: {
		"ci-ok": { needs: string[]; steps: { run: string; env?: Record<string, string> }[] };
		webkit: { name: string };
		smoke: MatrixJob<{ browser: string[]; lane: string[] }>;
		"media-cleanup": MatrixJob<{ runner: string[] }>;
		"text-frame-qualification": MatrixJob<{ include: { runner: string }[] }>;
	};
};
const gate = workflow.jobs["ci-ok"];
const required = ["checks", "smoke", "webkit", "media-cleanup", "text-frame-qualification"];
const needs = Object.fromEntries(required.map((name) => [name, { result: "success" }]));
// Generate the API fixtures from the workflow so an added leg must also pass the by-name gate.
const { smoke, webkit, "media-cleanup": media, "text-frame-qualification": frames } = workflow.jobs;
const { browser: browsers, lane: lanes } = smoke.strategy.matrix;
function jobName(template: string, values: Record<string, string>) {
	return template.replace(/\$\{\{ matrix\.(\w+) \}\}/g, (_, key: string) => values[key]);
}
const jobs = [
	"checks",
	webkit.name,
	...browsers.flatMap((browser) => lanes.map((lane) => jobName(smoke.name, { browser, lane }))),
	...media.strategy.matrix.runner.map((runner) => jobName(media.name, { runner })),
	...frames.strategy.matrix.include.map((entry) => jobName(frames.name, entry)),
].map((name) => ({ name, conclusion: "success", run_attempt: 1 }));

// Exercise both steps with paginated responses, including failure after printing valid JSON.
function passes(hosted = jobs, prerequisites = needs, apiStatus = 0) {
	const command = gate.steps.map((step) => step.run).join("\n");
	return Bun.spawnSync({
		cmd: [
			"bash",
			"-eo",
			"pipefail",
			"-c",
			`gh() { printf '%s\\n' "$MOCK_JOBS"; return "$MOCK_API_STATUS"; }
${command}`,
		],
		env: {
			...process.env,
			NEEDS: JSON.stringify(prerequisites),
			ALLOWED_SKIPS: gate.steps[0].env?.ALLOWED_SKIPS,
			MOCK_JOBS: [hosted.slice(0, 5), hosted.slice(5)]
				.map((page) => JSON.stringify({ jobs: page }))
				.join("\n"),
			MOCK_API_STATUS: String(apiStatus),
		},
	}).success;
}

test("ci-ok includes every PR job and refuses unsuccessful prerequisites", () => {
	expect(gate.needs.toSorted()).toEqual(required.toSorted());
	expect(
		Object.keys(workflow.jobs)
			.filter((name) => !["ci-ok", "audit"].includes(name))
			.sort(),
	).toEqual(required.toSorted());
	expect(passes()).toBe(true);
	expect(passes(jobs, {})).toBe(false);
	for (const result of ["skipped", "cancelled", "abandoned", "failure"]) {
		expect(passes(jobs, { ...needs, webkit: { result } })).toBe(false);
	}
});

test("even with successful needs, ci-ok verifies each job by name and fails on API errors", () => {
	for (const job of jobs) {
		expect(passes(jobs.filter((entry) => entry !== job))).toBe(false);
	}
	expect(passes([{ ...jobs[0], name: "checks-old" }, ...jobs.slice(1)])).toBe(false);
	expect(passes(jobs, needs, 1)).toBe(false);
});

test("only the latest attempt of each leg counts, regardless of API order", () => {
	for (const conclusion of ["failure", "cancelled", "skipped"]) {
		const retry = { ...jobs[2], run_attempt: 2 };
		const failed = { ...jobs[2], conclusion };
		expect(passes([failed, ...jobs.slice(3), ...jobs.slice(0, 2)])).toBe(false);
		expect(passes([retry, failed, ...jobs.slice(3), ...jobs.slice(0, 2)])).toBe(true);
		expect(passes([...jobs, { ...retry, conclusion }])).toBe(false);
	}
});
