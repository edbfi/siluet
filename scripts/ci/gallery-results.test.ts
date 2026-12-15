import { expect, test } from "bun:test";
import { checkJourneys } from "./gallery-results";

const ordinary = "Seedream mixed delivery on ordinary Save";
const guarded = "Seedream mixed delivery under guarded capture";
const run = (title: string, projectName: string) => ({
	title,
	tests: [
		{ projectName, expectedStatus: "passed", status: "expected", results: [{ status: "passed" }] },
	],
});
const engines = ["chromium", "webkit"];
const valid = engines.flatMap((engine) => [run(ordinary, engine), run(guarded, engine)]);

test("each engine must pass both exact Seedream journeys once", () => {
	const check = (specs: typeof valid) => checkJourneys([{ specs }], engines, [ordinary, guarded]);
	check(valid);
	expect(() => check([...valid, run(ordinary, "webkit")])).toThrow();
	const rest = valid.slice(0, -1);
	expect(() => check([...rest, run(guarded, "firefox")])).toThrow();
	expect(() => check([...rest, run(`${guarded} renamed`, "webkit")])).toThrow();
	for (const status of ["skipped", "failed", "timedOut", "interrupted"]) {
		const specs = structuredClone(valid);
		specs[0].tests[0].results[0].status = status;
		expect(() => check(specs)).toThrow();
	}
});
