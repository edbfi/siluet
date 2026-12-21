import { expect, test } from "bun:test";
import { pairJpegPins } from "../../tests/fixtures/video/pair-jpegs";
import { browserRSS, common, invocation, metadata } from "../../tests/fixtures/video/wide-journey";
import { checkWideJourney, wideCases } from "./wide-measurement";

test("both 46 s orientations measure the same video with and without its JPEG in isolated Chromium processes", () => {
	const journeys = (engine: string) =>
		wideCases(engine).filter((j) => j.prefix === "GALLERY-PAIR-SAVE");
	expect(journeys("firefox")).toBeEmpty();
	expect(journeys("webkit")).toBeEmpty();
	const runs = journeys("chromium");
	expect(runs.map((j) => j.title).sort()).toEqual([
		"HappyWan Save pair-candidate landscape",
		"HappyWan Save pair-candidate portrait",
		"HappyWan Save shared-video landscape",
		"HappyWan Save shared-video portrait",
	]);
	for (const run of runs) {
		const pair = run.build === "pair-candidate";
		const record = {
			...common,
			attempt: "1",
			build: run.build,
			mode: run.mode,
			journey: run.title,
			fixture: {
				...run.clip,
				bytes: 64 * 2 ** 20,
				moovBytes: 4 * 2 ** 20,
				videoSamples: 2760,
				audioSamples: 2317,
			},
			frame: pair ? pairJpegPins[run.mode] : null,
			calls: { submits: 1, status: 1, downloads: pair ? 2 : 1 },
			viewing: "frame presented",
			posterStatus: 204,
			statusTrigger: pair ? "manual-refresh" : "automatic",
			unit: 1024,
			serverPeakBytes: 4000,
			offlinePeakBytes: 3000,
			browserRSS,
			saveElapsedMs: 10,
			statusWaitMs: 6,
			publicationMs: 4,
			offlineElapsedMs: 2,
		};
		const check = (patch: object = {}, pids = new Set<number>()) =>
			checkWideJourney(
				{ ...record, ...patch },
				run,
				{ ...metadata, attempt: "1" },
				invocation,
				pids,
			);
		const used = new Set<number>();
		check({}, used);
		expect(() => check({}, used)).toThrow();
		for (const patch of [
			{ build: "shared-control" },
			{ frame: pair ? null : pairJpegPins[run.mode] },
			{ fixture: { ...record.fixture, seconds: 45 } },
			{ calls: { ...record.calls, status: 2 } },
			{ viewing: "explicit refusal" },
			{ posterStatus: undefined },
			{ statusTrigger: pair ? "automatic" : "manual-refresh" },
			{ calls: { ...record.calls, downloads: pair ? 1 : 2 } },
			{ serverPeakBytes: 0 },
			{ offlinePeakBytes: 0 },
			{ browserRSS: { ...browserRSS, samples: 1 } },
			{ saveElapsedMs: 11 },
			{ publicationMs: 0 },
			{ offlineElapsedMs: Infinity },
		])
			expect(() => check(patch)).toThrow();
	}
});
