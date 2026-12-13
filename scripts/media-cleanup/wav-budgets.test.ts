import { expect, test } from "bun:test";
import libraryFigures from "./wav-budget-figures.json";
import {
	checkWavBudget,
	deriveWavCeilings,
	deriveWavRouteCeilings,
	wavCases,
	wavRunners,
} from "./wav-budgets";
import routeFigures from "./wav-route-budget-figures.json";

const MiB = 1024 * 1024;
const peakRecord = (peakMiB: number) =>
	Object.fromEntries(wavCases.map((name) => [name, peakMiB * MiB]));

test("W1 library and route ceilings use the larger of both Linux peaks", () => {
	const runners: Record<string, ReturnType<typeof peakRecord>> = {
		"linux-x64": peakRecord(60),
		"linux-arm64": peakRecord(65),
	};
	const run = { id: 1, head: "1234567", bun: "1.4.5" };
	const ceilings = deriveWavCeilings({ run, runners });
	expect(ceilings).toEqual(Object.fromEntries(wavCases.map((name) => [name, 128])));
	expect(deriveWavRouteCeilings({ run, runners, scope: "built-http-route" })).toEqual(ceilings);
	expect(
		deriveWavCeilings({ run, runners: { ...runners, "darwin-arm64": peakRecord(96) } }),
	).toEqual(ceilings);
	runners["linux-x64"].combined = 1643 * MiB;
	expect(() => deriveWavCeilings({ run, runners })).toThrow("2,464 MiB");
	delete runners["linux-x64"].combined;
	expect(() => deriveWavCeilings({ run, runners })).toThrow("combined");
	delete runners["linux-x64"];
	expect(() => deriveWavCeilings({ run, runners })).toThrow("linux-x64");
});

test("W1 collects measurements before calibration and enforces the hard time and combined limits", () => {
	expect(deriveWavCeilings(null)).toBeNull();
	expect(() => checkWavBudget("clean-8000000", 70 * MiB, 100, null)).not.toThrow();
	expect(() => checkWavBudget("clean-8000000", 70 * MiB, 30_001, null)).toThrow("30 s");
	expect(() => checkWavBudget("combined", 1642 * MiB, 100, null)).not.toThrow();
	expect(() => checkWavBudget("combined", 1_742_647_296, 100, null)).toThrow("2496 MiB");
	expect(() => checkWavBudget("combined", 2464 * MiB + 1, 100, null)).toThrow("2,464 MiB");
});

test("W1 compares raw peak bytes against the calibrated ceiling", () => {
	const runners = Object.fromEntries(wavRunners.map((runner) => [runner, peakRecord(64)]));
	const ceilings = deriveWavCeilings({ run: { id: 1, head: "1234567", bun: "1.4.5" }, runners });
	expect(() => checkWavBudget("clean-8000000", 96 * MiB, 30_000, ceilings)).not.toThrow();
	expect(() => checkWavBudget("clean-8000000", 96 * MiB + 1, 100, ceilings)).toThrow("96 MiB");
});

test("the calibrated combined case uses the qualified ceiling on later runs", () => {
	const runners = Object.fromEntries(wavRunners.map((runner) => [runner, peakRecord(1500)]));
	const ceilings = deriveWavCeilings({ run: { id: 1, head: "1234567", bun: "1.4.5" }, runners });
	expect(ceilings?.combined).toBe(2272);
	expect(() => checkWavBudget("combined", 1700 * MiB, 100, ceilings)).not.toThrow();
	expect(() => checkWavBudget("combined", 2273 * MiB, 100, ceilings)).toThrow("2272 MiB");
});

test("the built listener derives its own ceilings independently of the hosted library pins", () => {
	expect(deriveWavRouteCeilings(null)).toBeNull();
	expect(() => deriveWavRouteCeilings(libraryFigures)).toThrow("built HTTP listener");
	const library = deriveWavCeilings(libraryFigures);
	expect(library?.["clean-32000000"]).toBe(160);
	expect(library?.combined).toBe(2272);
	const route = deriveWavRouteCeilings(routeFigures);
	expect(route?.["clean-32000000"]).toBe(320);
	expect(route?.combined).toBe(2336);
});
