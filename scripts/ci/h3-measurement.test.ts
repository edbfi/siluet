import { expect, test } from "bun:test";
import figures from "../gallery/h3-figures.json";
import { checkH3Measurement } from "./h3-measurement";

const MiB = 1024 * 1024;
for (const workload of ["ordinary", "production"] as const) {
	const { journey, images, videos, readings } = figures[workload];
	const file = (fixture: (typeof images)[number]) => ({ ...fixture, waitMs: 1.5, transferMs: 5 });
	const sample = {
		commit: figures.commit,
		tree: figures.tree,
		journey,
		browserName: "chromium",
		platform: process.platform,
		arch: process.arch,
		bun: figures.bun,
		turso: figures.turso,
		sharp: figures.sharp,
		vips: figures.vips,
		playwright: figures.playwright,
		browserVersion: figures.browsers.chromium,
		serverPeakBytes: (workload === "ordinary" ? 1472 : 1568) * MiB,
		offlinePeakBytes: (workload === "ordinary" ? 960 : 864) * MiB,
		unit: 1024,
		browserRSS:
			process.platform === "darwin"
				? null
				: {
						...readings[0].browserRSS,
						peakBytes: (workload === "ordinary" ? 3968 : 3648) * MiB,
					},
		images: images.map(file),
		videos: videos.map(file),
		clipBytes: figures.clipBytes,
		clipSha256: figures.clipSha256,
		exportBytes: figures.exportBytes,
		exportSha256: figures.exportSha256,
		heldBytes: [10, 20, 30],
		imagesAtD6: [10, 20],
		readAtPreview: 100,
		originalBytes: figures.exportBytes,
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
			sample.commit,
		);

	test(`H3 Max ${workload} report enforces the workload's byte ceilings`, () => {
		check({});
		expect(() => check({ serverPeakBytes: sample.serverPeakBytes + 1 })).toThrow(/exceeded/);
		expect(() => check({ offlinePeakBytes: sample.offlinePeakBytes + 1 })).toThrow(/exceeded/);
		const rss = sample.browserRSS;
		if (rss) {
			expect(() => check({ browserRSS: { ...rss, peakBytes: rss.peakBytes + 1 } })).toThrow(
				/exceeded/,
			);
			expect(() => check({ browserRSS: null })).toThrow(/Invalid/);
		} else {
			expect(() => check({ browserRSS: readings[0].browserRSS })).toThrow(/Invalid/);
		}
	});

	test(`H3 Max ${workload} requires the calibrated fixture identities`, () => {
		const wrong = "a".repeat(64);
		for (const key of ["images", "videos"] as const) {
			for (const index of sample[key].keys()) {
				const files = structuredClone(sample[key]);
				files[index].sha256 = wrong;
				expect(() => check({ [key]: files })).toThrow(/fixture/);
			}
		}
		expect(() => check({ clipSha256: wrong })).toThrow(/fixture/);
		expect(() => check({ clipBytes: sample.clipBytes + 1 })).toThrow(/fixture/);
		expect(() => check({ exportSha256: wrong })).toThrow(/fixture/);
	});

	test(`H3 Max ${workload} requires one complete sample for the requested journey`, () => {
		check({ mixedMs: 6, exportMs: 5 });
		expect(() => check()).toThrow();
		expect(() => check({}, {})).toThrow();
		const other = workload === "ordinary" ? figures.production : figures.ordinary;
		for (const change of [
			{ commit: sample.tree },
			{ journey: other.journey },
			{ browserName: "firefox" },
			{ serverPeakBytes: 0 },
			{ offlinePeakBytes: -1 },
			{ unit: 0 },
			{ videos: other.videos.map(file) },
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
			{
				mixedMs: 6,
				exportMs: 5,
				images: [{ ...sample.images[0], waitMs: 1.75 }, sample.images[1]],
			},
			{ tree: sample.commit },
			{ clipSha256: [sample.clipSha256] },
		])
			expect(() => check(change)).toThrow();
	});
}
