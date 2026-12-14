import { expect, test } from "bun:test";
import audioFigures from "./m2-mp4-budget-figures.json";
import combinedFigures from "./s2-mp4-budget-figures.json";
import streamedFigures from "./s2-wav-budget-figures.json";
import libraryFigures from "./wav-budget-figures.json";
import {
	checkWavBudget,
	checkWavSpread,
	deriveMp4AudioCeilings,
	deriveMp4CombinedCeiling,
	deriveStreamedWavCeilings,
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

test("S2 calibrates the streamed listener separately, including image preparation during dispatch", () => {
	const name = "image-preparation-with-dispatch";
	const figures = {
		scope: "s2-built-http-route",
		run: routeFigures.run,
		runners: { "linux-x64": peakRecord(60), "linux-arm64": peakRecord(65) },
	};
	expect(() => deriveStreamedWavCeilings(null)).toThrow("S2");
	expect(() => deriveStreamedWavCeilings(routeFigures)).toThrow("S2");
	figures.runners["linux-x64"][name] = 192 * MiB;
	expect(() => deriveStreamedWavCeilings(figures)).toThrow(name);
	figures.runners["linux-arm64"][name] = 193 * MiB;
	const ceilings = deriveStreamedWavCeilings(figures);
	expect(ceilings?.["clean-8000000"]).toBe(128);
	expect(ceilings?.[name]).toBe(320);
	expect(() => checkWavBudget(name, 320 * MiB + 1, 100, ceilings)).toThrow("320 MiB");
	figures.runners["linux-x64"]["clean-32000000"] += 24_000_000;
	expect(() => deriveStreamedWavCeilings(figures)).toThrow("clean");
});

test("S2 checks RSS spread separately in each cleaning mode at the same sample count", () => {
	const peaks = peakRecord(100);
	peaks.combined = 1500 * MiB;
	for (const name of wavCases) if (name.startsWith("original")) peaks[name] = 130 * MiB;
	expect(checkWavSpread(peaks)).toEqual({ clean: 0, original: 0 });
	peaks["original-32000000"] += 24_000_000;
	expect(() => checkWavSpread(peaks)).toThrow("original");
});

test("M1b rejects missing or unrelated combined MP4 figures", () => {
	expect(() => deriveMp4CombinedCeiling(null)).toThrow("MP4");
	expect(() => deriveMp4CombinedCeiling(routeFigures)).toThrow("MP4");
});

test("M2 calibrates all AAC cases independently of silent and combined MP4 peaks", () => {
	const peaks = { "15MB": 60 * MiB, "30MB": 60 * MiB, "60MB": 62 * MiB, maximum: 84 * MiB };
	const figures = {
		scope: "m2-mp4-preparation",
		run: routeFigures.run,
		runners: { "linux-x64": peaks, "linux-arm64": { ...peaks, "15MB": 65 * MiB } },
	};
	expect(() => deriveMp4AudioCeilings(null)).toThrow("AAC");
	expect(() => deriveMp4AudioCeilings({ ...figures, scope: "s2-mp4-combined" })).toThrow("AAC");
	expect(deriveMp4AudioCeilings(figures)).toEqual({
		"15MB": 128,
		"30MB": 96,
		"60MB": 96,
		maximum: 128,
	});
	figures.runners["linux-arm64"].maximum = 0;
	expect(() => deriveMp4AudioCeilings(figures)).toThrow("linux-arm64 / maximum");
});

test("the hosted S2 and M2 pins reproduce the three independent upload budgets", () => {
	expect(deriveStreamedWavCeilings(streamedFigures)).toEqual({
		"clean-8000000": 320,
		"original-8000000": 320,
		"clean-16000000": 320,
		"original-16000000": 288,
		"clean-32000000": 320,
		"original-32000000": 320,
		"image-preparation-with-dispatch": 512,
		combined: 2400,
	});
	expect(deriveMp4CombinedCeiling(combinedFigures)).toEqual({ combined: 2432 });
	expect(deriveMp4AudioCeilings(audioFigures)).toEqual({
		"15MB": 128,
		"30MB": 128,
		"60MB": 128,
		maximum: 160,
	});
});
