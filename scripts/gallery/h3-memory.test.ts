import { expect, test } from "bun:test";
import figures from "./h3-figures.json";
import { checkH3Memory, h3CeilingsMiB } from "./h3-memory";
import seedream from "./seedream-figures.json";

const MiB = 1024 * 1024;
const ceiling = (bytes: number[]) => Math.ceil((Math.max(...bytes) * 1.5) / (32 * MiB)) * 32;

// Exact mixed server, offline server and browser bytes from Linux Qualification 49753395983.
const peaks = {
	ordinary: [
		["arm64/chromium", 1009119232, 659144704, 1359147008],
		["x64/chromium", 1002397696, 433852416, 1421008896],
		["x64/firefox", 1008009216, 510865408, 2286301184],
		["x64/webkit", 577601536, 515760128, 2757070848],
	],
	production: [
		["arm64/chromium", 1075965952, 589672448, 1355468800],
		["x64/chromium", 1076432896, 435892224, 1409331200],
		["x64/firefox", 847691776, 429834240, 2264174592],
		["x64/webkit", 767561728, 429948928, 2543644672],
	],
};

test("H3 Max calibration identifies the two video pairs and shared Gallery fixtures", () => {
	expect(figures.run).toBe("49753395983");
	expect(figures.commit).toBe("50cf6a1742e3a99770c836aca4d4255b7be34924");
	expect(figures.platform).toBe("linux");
	expect(figures.clipBytes).toBe(seedream.clipBytes);
	expect(figures.clipSha256).toBe(
		"b2fa5755a2dbcd3f357c313d0f01c4f952096f04607290041323620f49e97ca7",
	);
	expect(figures.exportBytes).toBe(seedream.exportBytes);
	expect(figures.exportSha256).toBe(seedream.exportSha256);
	expect(figures.ordinary.images).toEqual(seedream.guarded.images);
	expect(figures.production.images).toEqual(seedream.guarded.images);
	expect(figures.ordinary.videos[0]).toEqual(figures.production.videos[0]);
	expect(figures.ordinary.videos.map((file) => file.verified)).toEqual([true, true]);
	expect(figures.production.videos.map((file) => file.verified)).toEqual([true, false]);
	expect(
		[...figures.ordinary.videos, figures.production.videos[1]].map(({ size, sha256 }) => [
			size,
			sha256,
		]),
	).toEqual([
		[64 * MiB, "3e1102bd18546b92ce30eb73be32f72043ae1f85c915e50f9669c748ffde6cc4"],
		[64 * MiB, "ea9eef77863c68e7992abc5d511e74e4a946ab58de777c0c2221c1f7a637dfa2"],
		[512 * MiB, "5534a8d8555c69480bd6929f718bd0255323cdf56828d26a5892d06fd6fc2d55"],
	]);
});

for (const workload of ["ordinary", "production"] as const) {
	const { readings } = figures[workload];
	const limits = h3CeilingsMiB[workload];
	test(`H3 Max ${workload} ceilings use the highest exact bytes per column`, () => {
		expect(
			readings.map((row) => [
				`${row.arch}/${row.browserName}`,
				row.serverPeakBytes,
				row.offlinePeakBytes,
				row.browserRSS.peakBytes,
			]),
		).toEqual(peaks[workload]);
		for (const row of readings) checkH3Memory(workload, { platform: figures.platform, ...row });
		expect(limits).toEqual({
			server: ceiling(readings.map((row) => row.serverPeakBytes)),
			offline: ceiling(readings.map((row) => row.offlinePeakBytes)),
			browser: ceiling(readings.map((row) => row.browserRSS.peakBytes)),
		});
	});

	for (const platform of ["linux", "darwin"]) {
		test(`H3 Max ${workload} enforces inclusive byte ceilings on ${platform}`, () => {
			const browserRSS = { ...readings[0].browserRSS, peakBytes: limits.browser * MiB };
			const atLimit = {
				platform,
				serverPeakBytes: limits.server * MiB,
				offlinePeakBytes: limits.offline * MiB,
				browserRSS: platform === "linux" ? browserRSS : null,
			};
			checkH3Memory(workload, atLimit);
			for (const field of ["serverPeakBytes", "offlinePeakBytes"] as const) {
				expect(() => checkH3Memory(workload, { ...atLimit, [field]: atLimit[field] + 1 })).toThrow(
					/exceeded/,
				);
			}
			if (platform === "linux") {
				expect(() =>
					checkH3Memory(workload, {
						...atLimit,
						browserRSS: { ...browserRSS, peakBytes: browserRSS.peakBytes + 1 },
					}),
				).toThrow(/exceeded/);
			} else {
				expect(() => checkH3Memory(workload, { ...atLimit, browserRSS })).toThrow(/Invalid/);
			}
		});
	}
}

test("H3 Max rejects missing or invalid peaks and incomplete Linux browser sampling", () => {
	const linux = { platform: "linux", ...figures.ordinary.readings[0] };
	const check = (change: object) => checkH3Memory("ordinary", { ...linux, ...change });
	const browser = (change: object) => check({ browserRSS: { ...linux.browserRSS, ...change } });
	for (const value of [undefined, null, "1", 0, -1, 1.5, Number.NaN, Infinity, 2 ** 53]) {
		expect(() => check({ serverPeakBytes: value })).toThrow(/Invalid/);
		expect(() => check({ offlinePeakBytes: value })).toThrow(/Invalid/);
		expect(() => browser({ peakBytes: value })).toThrow(/Invalid/);
		expect(() => browser({ samples: value })).toThrow(/Invalid/);
	}
	for (const browserRSS of [null, undefined])
		expect(() => check({ browserRSS })).toThrow(/Invalid/);
	expect(() => browser({ samples: 1 })).toThrow(/Invalid/);
	expect(() => browser({ intervalMs: 200 })).toThrow(/Invalid/);
	expect(() => browser({ sharedPagesCountedPerProcess: false })).toThrow(/Invalid/);
});
