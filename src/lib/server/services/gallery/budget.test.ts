import { expect, test } from "bun:test";
import { largeImageLimits } from "../../../shared/gallery/limits";
import figures from "./budget-figures.json";
import { rssCeilingsMiB } from "./budgets";

type Name = keyof typeof figures.scenarios;

const runners = Object.values(figures.runners);
const scenarios = Object.keys(figures.scenarios);
const largeScenarios = Object.entries(figures.scenarios)
	.filter(([name, { profile }]) => profile === "8k" && name !== "reads")
	.map(([name]) => name);

test("one CI run records every scenario on both runners", () => {
	expect(figures.run).toEqual({ id: 46455669213, head: "1b114a82", bun: "1.4.5" });
	expect(Object.keys(figures.runners).sort()).toEqual(["darwin-arm64", "linux-arm64"]);
	for (const runner of runners) {
		expect(Object.keys(runner.peakMiB).sort()).toEqual([...scenarios].sort());
		expect(Object.keys(runner.totalMs).sort()).toEqual([...scenarios].sort());
		// Every 8K verification is timed: alone in a save, and in order under contention.
		expect(Object.keys(runner.verifyMs).sort()).toEqual([...largeScenarios].sort());
		for (const [scenario, times] of Object.entries(runner.verifyMs))
			expect(times, scenario).toHaveLength(
				figures.scenarios[scenario as Name].scenario === "save" ? 1 : 2,
			);
	}
});

test("each ceiling is 1.5 × the worse CI runner's recorded peak, rounded up to 32 MiB", () => {
	const derived = Object.fromEntries(
		scenarios.map((scenario) => {
			const worst = Math.max(
				...runners.map(
					(runner) => (runner.peakMiB as Record<string, number>)[scenario] ?? Number.NaN,
				),
			);
			return [scenario, Math.ceil((1.5 * worst) / 32) * 32];
		}),
	);
	for (const [scenario, ceiling] of Object.entries(derived))
		expect(Number.isInteger(ceiling), scenario).toBe(true);
	expect<Record<string, number>>(rssCeilingsMiB).toEqual(derived);
	// The 8K profile is workable only while its combined ceiling stays within 3,072 MiB (G13b §4).
	expect(Math.max(...Object.values(rssCeilingsMiB))).toBeLessThanOrEqual(3072);
});

test("the 8K profile's verify timeout is three times its slowest recorded verification, in whole seconds", () => {
	const worst = Math.max(...runners.flatMap((runner) => Object.values(runner.verifyMs).flat()));
	expect<number>(largeImageLimits.verifySeconds).toBe(Math.ceil((3 * worst) / 1000));
});

test("every recorded scenario finishes under the harness's 55 s, and so under the test's 60 s", () => {
	for (const runner of runners)
		for (const [scenario, total] of Object.entries(runner.totalMs))
			expect(total, `${runner.job} ${scenario}`).toBeLessThan(55_000);
});
