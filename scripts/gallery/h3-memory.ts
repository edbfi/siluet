export const h3CeilingsMiB = {
	ordinary: { server: 1472, offline: 960, browser: 3968 },
	production: { server: 1568, offline: 864, browser: 3648 },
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

export function checkH3Memory(
	workload: keyof typeof h3CeilingsMiB,
	{ platform, serverPeakBytes, offlinePeakBytes, browserRSS }: Measurement,
) {
	const limits = h3CeilingsMiB[workload];
	function checkPeak(name: string, bytes: number, ceilingMiB: number) {
		if (!Number.isSafeInteger(bytes) || bytes <= 0)
			throw new Error(`Invalid H3 Max ${workload} ${name} RSS peak: ${bytes}.`);
		if (bytes > ceilingMiB * 1024 * 1024)
			throw new Error(
				`H3 Max ${workload} ${name} RSS of ${bytes} bytes exceeded ${ceilingMiB} MiB.`,
			);
	}

	checkPeak("mixed server", serverPeakBytes, limits.server);
	checkPeak("offline server", offlinePeakBytes, limits.offline);
	if (platform === "darwin") {
		if (browserRSS !== null) throw new Error("Invalid H3 Max browser sampling on macOS.");
		return;
	}
	if (
		platform !== "linux" ||
		browserRSS?.intervalMs !== 100 ||
		!Number.isSafeInteger(browserRSS.samples) ||
		browserRSS.samples < 2 ||
		browserRSS.sharedPagesCountedPerProcess !== true
	)
		throw new Error(`Invalid H3 Max ${workload} browser RSS samples.`);
	checkPeak("browser", browserRSS.peakBytes, limits.browser);
}
