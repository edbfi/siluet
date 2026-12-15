export const seedreamCeilingsMiB = {
	ordinary: { server: 1504, offline: 960, browser: 3968 },
	guarded: { server: 1344, offline: 608, browser: 3424 },
};

type Measurement = {
	platform: string;
	serverPeakBytes: number;
	offlinePeakBytes: number;
	browserRSS: {
		intervalMs: number;
		samples: number;
		peakBytes: number;
		sharedPagesCountedPerProcess: boolean;
	} | null;
};

export function checkSeedreamMemory(
	workload: keyof typeof seedreamCeilingsMiB | "production",
	{ platform, serverPeakBytes, offlinePeakBytes, browserRSS }: Measurement,
) {
	const limits = seedreamCeilingsMiB[workload === "production" ? "guarded" : workload];
	function checkPeak(name: string, bytes: number, ceilingMiB: number) {
		if (!Number.isSafeInteger(bytes) || bytes <= 0)
			throw new Error(`Invalid ${workload} ${name} RSS peak: ${bytes}.`);
		if (bytes > ceilingMiB * 1024 * 1024)
			throw new Error(
				`Seedream ${workload} ${name} RSS of ${bytes} bytes exceeded ${ceilingMiB} MiB.`,
			);
	}

	checkPeak("mixed server", serverPeakBytes, limits.server);
	checkPeak("offline server", offlinePeakBytes, limits.offline);
	if (platform === "darwin") return;
	if (
		browserRSS?.intervalMs !== 100 ||
		!Number.isSafeInteger(browserRSS.samples) ||
		browserRSS.samples < 2 ||
		browserRSS.sharedPagesCountedPerProcess !== true
	)
		throw new Error(`Invalid ${workload} browser RSS samples.`);
	checkPeak("browser", browserRSS.peakBytes, limits.browser);
}
