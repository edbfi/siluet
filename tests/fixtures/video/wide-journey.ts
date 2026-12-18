export const metadata = {
	commit: "a".repeat(40),
	tree: "b".repeat(40),
	runId: "1",
	job: "linux",
	attempt: "2",
	runnerImage: "ubuntu24",
	runnerVersion: "20261218",
	platform: "linux",
	arch: "x64",
	browserName: "chromium",
	bun: "1.4.5",
	playwright: "1.66.0",
	turso: "0.8.4",
	sharp: "0.35.6",
	vips: "8.18.8",
	browserVersion: "160.0",
};
export const invocation = crypto.randomUUID();
export const common = {
	...metadata,
	invocation,
	worker: 123,
	workerIndex: 0,
	browserPid: 124,
	serverPids: [125, 126],
};
export const browserRSS = {
	intervalMs: 100,
	samples: 2,
	peakBytes: 123,
	sharedPagesCountedPerProcess: true,
};
