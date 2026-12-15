import { expect, test } from "bun:test";
import { checkH3Measurement } from "./h3-measurement";

test("the H3 calibration must identify one complete sample for the requested workload", () => {
	const journey = "H3 Max mixed delivery on production Save";
	const commit = "a".repeat(40);
	const file = (size: number, id: string, verified: boolean) => ({
		size: size * 1024 * 1024,
		sha256: id.repeat(64),
		unknownLength: true,
		verified,
		waitMs: 1.5,
		transferMs: 5,
	});
	const sample = {
		commit,
		tree: "b".repeat(40),
		journey,
		browserName: "chromium",
		platform: process.platform,
		arch: process.arch,
		bun: "1",
		turso: "1",
		sharp: "1",
		vips: "1",
		playwright: "1",
		browserVersion: "1",
		serverPeakBytes: 100,
		offlinePeakBytes: 200,
		unit: 1024,
		browserRSS:
			process.platform === "darwin"
				? null
				: { intervalMs: 100, samples: 2, peakBytes: 300, sharedPagesCountedPerProcess: true },
		images: [file(80, "1", true), file(512, "2", false)],
		videos: [file(64, "3", true), file(512, "4", false)],
		clipBytes: 100,
		clipSha256: "5".repeat(64),
		exportBytes: 257 * 1024 * 1024,
		exportSha256: "6".repeat(64),
		heldBytes: [10, 20, 30],
		imagesAtD6: [10, 20],
		readAtPreview: 100,
		originalBytes: 257 * 1024 * 1024,
		exportAtD6: 65536,
		exportAtVerify: 65536,
		exportMs: 10,
		mixedMs: 90,
		offlineMs: 40,
	};
	const check = (...entries: Record<string, unknown>[]) =>
		checkH3Measurement(
			entries.map((entry) => ({ text: `h3-mixed ${JSON.stringify({ ...sample, ...entry })}\n` })),
			journey,
			"chromium",
			sample.tree,
			commit,
		);
	check({});
	check({ mixedMs: 6, exportMs: 5 });
	expect(() => check()).toThrow();
	expect(() => check({}, {})).toThrow();
	for (const change of [
		{ commit: sample.tree },
		{ browserName: "firefox" },
		{ serverPeakBytes: 0 },
		{ offlinePeakBytes: -1 },
		{ videos: [sample.videos[0], file(64, "4", true)] },
		{ exportAtVerify: 0 },
		{ exportAtD6: sample.exportBytes, exportAtVerify: sample.exportBytes },
		{ mixedMs: 0 },
		{ heldBytes: undefined },
		{ heldBytes: [10, 20, sample.videos[0].size] },
		{ imagesAtD6: [10, 21] },
		{ imagesAtD6: undefined },
		{ originalBytes: sample.exportBytes - 1 },
		{ readAtPreview: 0 },
		{ readAtPreview: 65_537 },
		{ exportMs: sample.mixedMs + 1 },
		{ mixedMs: 6, exportMs: 5, images: [{ ...sample.images[0], waitMs: 1.75 }, sample.images[1]] },
		{ tree: commit },
		{ clipSha256: [sample.clipSha256] },
	])
		expect(() => check(change)).toThrow();
});
