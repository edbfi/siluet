import { expect, test } from "bun:test";
import figures from "./seedream-figures.json";
import { checkSeedreamMemory, seedreamCeilingsMiB } from "./seedream-memory";
import { serverPeakBytes } from "./text-frame-measurement";

const MiB = 1024 * 1024;
const ceiling = (bytes: number[]) => Math.ceil((Math.max(...bytes) * 1.5) / (32 * MiB)) * 32;

for (const workload of ["ordinary", "guarded"] as const) {
	const { readings, images } = figures[workload];
	test(`Seedream ${workload} ceilings use the highest exact bytes per column from #350`, () => {
		expect(images.map((image) => image.size)).toEqual([
			80 * MiB,
			(workload === "ordinary" ? 80 : 512) * MiB,
		]);
		expect(readings.map((row) => `${row.arch}/${row.browserName}`).sort()).toEqual([
			"arm64/chromium",
			"x64/chromium",
			"x64/firefox",
			"x64/webkit",
		]);
		for (const row of readings)
			checkSeedreamMemory(workload, { platform: figures.platform, ...row });
		expect(seedreamCeilingsMiB[workload]).toEqual({
			server: ceiling(readings.map((row) => row.serverPeakBytes)),
			offline: ceiling(readings.map((row) => row.offlinePeakBytes)),
			browser: ceiling(readings.map((row) => row.browserRSS.peakBytes)),
		});
	});
}

for (const workload of ["ordinary", "guarded", "production"] as const) {
	const baseline = workload === "production" ? "guarded" : workload;
	const limits = seedreamCeilingsMiB[baseline];
	const serverPeakBytes = limits.server * MiB;
	const offlinePeakBytes = limits.offline * MiB;
	const browserRSS = {
		...figures[baseline].readings[0].browserRSS,
		peakBytes: limits.browser * MiB,
	};
	for (const platform of ["linux", "darwin"]) {
		const atLimit = {
			platform,
			serverPeakBytes,
			offlinePeakBytes,
			browserRSS: platform === "linux" ? browserRSS : null,
		};
		test(`Seedream ${workload} enforces inclusive byte ceilings on ${platform}`, () => {
			checkSeedreamMemory(workload, atLimit);
			for (const field of ["serverPeakBytes", "offlinePeakBytes"] as const) {
				expect(() =>
					checkSeedreamMemory(workload, { ...atLimit, [field]: atLimit[field] + 1 }),
				).toThrow(/exceeded/);
			}
			if (platform === "linux") {
				expect(() =>
					checkSeedreamMemory(workload, {
						...atLimit,
						browserRSS: { ...browserRSS, peakBytes: browserRSS.peakBytes + 1 },
					}),
				).toThrow(/exceeded/);
			}
		});
	}
}

test("server peaks require a decimal integer before converting maxRSS to bytes", () => {
	expect(serverPeakBytes("4096", 1)).toBe(4096);
	expect(serverPeakBytes("4096", 1024)).toBe(4096 * 1024);
	for (const raw of ["", "0", "1.5", "0x1", "1e3", "1\n", "-1"])
		expect(() => serverPeakBytes(raw, 1024)).toThrow(/Invalid/);
	expect(() => serverPeakBytes("9007199254740992", 1)).toThrow(/Invalid/);
	expect(() => serverPeakBytes("8796093022208", 1024)).toThrow(/Invalid/);
});

const linux = { platform: "linux", ...figures.ordinary.readings[0] };
test("Seedream rejects invalid or missing peaks and incomplete Linux browser sampling", () => {
	const check = (change: object) => checkSeedreamMemory("ordinary", { ...linux, ...change });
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
