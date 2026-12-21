import { expect, test } from "bun:test";
import { pairJpegPins } from "../../tests/fixtures/video/pair-jpegs";
import { wideClips, wideMixedPins } from "../../tests/fixtures/video/wide-preview";
import h3 from "../gallery/h3-figures.json";
import figures from "../gallery/pair-figures.json";
import { pairCeilingsMiB } from "./wide-memory";

test("paired ceilings cover both Linux jobs and all required engines on the pinned fixtures", () => {
	expect(figures.commit).toBe("fa72a3302a72fefbcd525784e7a5f681e2e34692");
	expect(figures.attempt).toBe(1);
	expect(figures.exportSha256).toBe(h3.exportSha256);
	expect(figures.clipSha256).toBe(h3.clipSha256);
	expect(figures.maximum).toEqual(pairJpegPins.maximum);
	const peaks = new Map<string, number>();
	const ids = new Set<string>();
	const modes = ["landscape", "portrait"] as const;
	for (const mode of modes) {
		expect(figures[mode].frame).toEqual(pairJpegPins[mode]);
		const clip = wideClips.find((c) => c.seconds === 46 && c.sha256 === wideMixedPins[mode][0]);
		if (!clip) throw Error(`Missing ${mode} clip`);
		expect(figures[mode].fixture).toMatchObject(clip);
	}
	for (const [arch, job] of Object.entries(figures.runners)) {
		const engines = arch === "x64" ? ["chromium", "firefox", "webkit"] : ["chromium"];
		const expected = [
			"chromium.thumbnail.landscape",
			...modes.flatMap((mode) => [
				`chromium.shared-video.${mode}`,
				`chromium.pair-candidate.${mode}`,
				...engines.map((engine) => `${engine}.mixed.${mode}`),
			]),
		];
		expect(job.measurements.map((r) => `${r.engine}.${r.workload}.${r.mode}`).sort()).toEqual(
			expected.sort(),
		);
		for (const row of job.measurements) {
			expect(row.invocation).toBeTruthy();
			ids.add(row.invocation);
			expect(row.build).toBe(row.workload === "shared-video" ? "shared-video" : "pair-candidate");
			if (row.workload === "mixed") {
				expect(row.viewing).toEqual(["frame presented"]);
				expect(row.videos?.map((v) => v.sha256)).toEqual([
					...wideMixedPins[row.mode as (typeof modes)[number]],
				]);
				expect(row.images?.map((v) => v.sha256)).toEqual([
					pairJpegPins.maximum.sha256,
					pairJpegPins.capture.sha256,
				]);
			} else expect(row.viewing).toBe("frame presented");
			if (row.workload === "thumbnail")
				expect(3 * (row.thumbnail?.generationMs ?? Infinity)).toBeLessThanOrEqual(5000);
			const workload = row.workload === "thumbnail" ? "thumbnail" : `${row.workload}.${row.mode}`;
			for (const [group, bytes] of Object.entries({
				server: row.serverPeakBytes,
				offline: row.offlinePeakBytes,
				browser: row.browser.peakBytes,
			})) {
				const key = `pair.${workload}.${group}`;
				peaks.set(key, Math.max(peaks.get(key) ?? 0, bytes));
			}
		}
	}
	expect(ids.size).toBe(18);
	expect(
		Object.fromEntries(
			[...peaks].map(([key, bytes]) => [key, 32 * Math.ceil((1.5 * bytes) / (32 * 2 ** 20))]),
		),
	).toEqual(pairCeilingsMiB);
});
