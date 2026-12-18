import { expect, test } from "bun:test";
import { wideClips, wideMixedPins } from "../../tests/fixtures/video/wide-preview";
import h3 from "../gallery/h3-figures.json";
import figures from "../gallery/wide-figures.json";
import { wideCeilingsMiB } from "./wide-memory";

const mib = 2 ** 20;
const { x64, arm64 } = figures.runners;

test("wide calibration covers both Linux jobs and the exact offline fixtures", () => {
	expect(figures.commit).toBe("6cd00baacfdb69c4ca981a8015a8a2dc7af4da1f");
	expect(figures.attempt).toBe(1);
	expect(figures.exportSha256).toBe(h3.exportSha256);
	expect(figures.clipSha256).toBe(h3.clipSha256);
	expect(figures.images).toEqual(h3.production.images);
	expect(x64.measurements).toHaveLength(41);
	expect(arm64.measurements).toHaveLength(15);
	const digests = wideClips.map((clip) => clip.sha256);
	expect(figures.clips.map((clip) => clip.sha256)).toEqual(digests);
	for (const job of [x64, arm64]) {
		expect(job.verifiers.map((item) => item.sha256)).toEqual(digests);
		for (const { maxRSS } of job.verifiers) expect(maxRSS.after).toBeLessThanOrEqual(128 * mib);
		expect(job.ordinarySave.peakBytes).toBeLessThanOrEqual(288 * mib);
	}
	for (const mode of ["ordinary", "landscape", "portrait"] as const)
		expect(figures.videos[mode].map((file) => file.sha256)).toEqual([...wideMixedPins[mode]]);
});

test("each wide workload uses the highest measured bytes in its own column", () => {
	const peaks = new Map<string, number>();
	let readings = 0;
	for (const row of [...x64.measurements, ...arm64.measurements]) {
		const record = (column: string, bytes: number) => {
			const key = `${row.workload}.${row.mode}.${column}`;
			peaks.set(key, Math.max(peaks.get(key) ?? 0, bytes));
			readings++;
		};
		if (row.browser) record("browser", row.browser.peakBytes);
		if (row.serverPeakBytes !== undefined) record("server", row.serverPeakBytes);
		if (row.offlinePeakBytes !== undefined) record("offline", row.offlinePeakBytes);
	}
	expect(readings).toBe(56);
	const expected = Object.fromEntries(
		[...peaks].map(([key, peak]) => [key, 32 * Math.ceil((1.5 * peak) / (32 * mib))]),
	);
	expect({
		"refusal.landscape.browser": null,
		"refusal.portrait.browser": null,
		...expected,
	}).toEqual(wideCeilingsMiB);
});
