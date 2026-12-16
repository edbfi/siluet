import { expect, test } from "bun:test";
import { checkJourneys } from "./gallery-results";

const titles = [
	"Seedream mixed delivery on ordinary Save",
	"Seedream mixed delivery under guarded capture",
	"Seedream mixed delivery on production Save",
	"Seedream production Save preserves an original beside an identical legacy request",
];
const run = (title: string, projectName: string) => ({
	title,
	tests: [
		{
			projectName,
			expectedStatus: "passed",
			status: "expected",
			results: [{ status: "passed", retry: 0 }],
		},
	],
});
const engines = ["chromium", "firefox", "webkit"];
const valid = engines.flatMap((engine) => titles.map((title) => run(title, engine)));
const check = (specs: typeof valid) => checkJourneys([{ specs }], engines, titles, "a".repeat(40));

test("each engine must pass every exact Seedream journey once on its first attempt", () => {
	check(valid);
	const [first, ...rest] = valid;
	expect(() => check(rest)).toThrow();
	expect(() => check([...valid, first])).toThrow();
	const renamed = run(`${first.title} renamed`, first.tests[0].projectName);
	expect(() => check([...rest, renamed])).toThrow();
	const retry = structuredClone(first);
	retry.tests[0].results[0].retry = 1;
	expect(() => check([...rest, retry])).toThrow();
	retry.tests[0].results.unshift({ status: "failed", retry: 0 });
	expect(() => check([...rest, retry])).toThrow();
	for (const status of ["skipped", "failed", "timedOut", "interrupted"]) {
		const specs = structuredClone(valid);
		specs[0].tests[0].results[0].status = status;
		expect(() => check(specs)).toThrow();
	}
});

test("a measured report cannot include the unmeasured twin", () => {
	expect(() =>
		checkJourneys([{ specs: valid }], engines, titles.slice(0, 3), "a".repeat(40)),
	).toThrow();
});
