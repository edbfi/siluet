import { expect, test } from "bun:test";
import { checkGuardedJourneys, guardedJourneys } from "./guarded-journeys";
import { wideCases } from "./wide-measurement";

/** Each listed file with its titles, in Playwright's order. */
async function listed(files: string[], env: Record<string, string> = {}) {
	const list = Bun.spawn(
		[process.execPath, "--bun", "playwright", "test", "--list", "--project=chromium"].concat(
			"--reporter=json",
			files.map((file) => `tests/browser/${file}`),
		),
		{ env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: undefined, ...env }, stderr: "inherit" },
	);
	const report: { suites: Listed[] } = await new Response(list.stdout).json();
	expect(await list.exited).toBe(0);
	const titles = ({ specs, suites = [] }: Listed): string[] => [
		...specs.map(({ title }) => title),
		...suites.flatMap(titles),
	];
	return Object.fromEntries(report.suites.map((suite) => [suite.file, titles(suite)]));
}

type Listed = { file: string; specs: { title: string }[]; suites?: Listed[] };

test("every spec file that needs a pair or Pro archive is qualified", async () => {
	const found: string[] = [];
	for await (const file of new Bun.Glob("**/*.spec.ts").scan("tests/browser"))
		if (
			/test\.skip\(\s*!process\.env\.SILUET_(PAIR|PAIR_POLL|SEEDANCE_PRO)_CANDIDATE\b/.test(
				await Bun.file(`tests/browser/${file}`).text(),
			)
		)
			found.push(file);
	expect(found.sort()).toEqual(Object.keys(guardedJourneys).sort());
});

test("every spec file that opens the Pro archive is run or measured", async () => {
	const qualified = [...Object.keys(guardedJourneys), ...wideCases("chromium").map((j) => j.file)];
	const found: string[] = [];
	for await (const file of new Bun.Glob("**/*.spec.ts").scan("tests/browser"))
		if (
			/\bproBuild\(|SILUET_SEEDANCE_PRO_CANDIDATE\b/.test(
				await Bun.file(`tests/browser/${file}`).text(),
			)
		)
			found.push(file);
	expect(found.sort()).toEqual(["seedance-pro-save.spec.ts", "seedance-pro.spec.ts"]);
	for (const file of found) expect(qualified).toContain(file);
	const save = "seedance-pro-save.spec.ts";
	const measured = wideCases("chromium").filter(({ file }) => file === save);
	expect(await listed([save], { SILUET_WIDE_SAVE: "1" })).toEqual({
		[save]: measured.map(({ title }) => title),
	});
});

test("the qualified guarded journeys are exactly the ones Playwright finds", async () => {
	expect(await listed(Object.keys(guardedJourneys))).toEqual(
		guardedJourneys as Record<string, string[]>,
	);
});

const passed = () => ({
	errors: [] as unknown[],
	suites: Object.entries(guardedJourneys).map(([file, titles]) => ({
		file,
		specs: titles.map((title) => ({
			title,
			tests: [
				{
					projectName: "chromium",
					expectedStatus: "passed",
					status: "expected",
					results: [{ status: "passed", retry: 0 }],
				},
			],
		})),
	})),
});

test("a skipped, failed, retried, missing, extra or renamed guarded journey fails qualification", () => {
	checkGuardedJourneys(passed());
	const changes: ((report: ReturnType<typeof passed>) => unknown)[] = [
		({ suites: [{ specs }] }) =>
			Object.assign(specs[0].tests[0], {
				expectedStatus: "skipped",
				status: "skipped",
				results: [{ status: "skipped", retry: 0 }],
			}),
		({ suites: [{ specs }] }) =>
			Object.assign(specs[0].tests[0], {
				status: "unexpected",
				results: [{ status: "failed", retry: 0 }],
			}),
		({ suites: [{ specs }] }) => {
			specs[0].tests[0].results[0].retry = 1;
		},
		({ suites: [{ specs }] }) => specs.pop(),
		({ suites: [{ specs }] }) => specs.push({ ...specs[0], title: "an extra journey" }),
		({ suites: [{ specs }] }) => {
			specs[0].title += " renamed";
		},
		({ suites }) => suites.pop(),
		(report) => {
			report.suites = [];
		},
		({ errors }) => errors.push({ message: "failed to load" }),
	];
	for (const change of changes) {
		const report = passed();
		change(report);
		expect(() => checkGuardedJourneys(report)).toThrow();
	}
});
