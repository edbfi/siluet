import { expect, test } from "bun:test";
import { wideClips } from "../../tests/fixtures/video/wide-preview";
import { checkPlayback, checkWideJourney, wideCases, wideRecord } from "./wide-measurement";

const engine = "chromium";
const journey = wideCases(engine)[0];
const line = 'GALLERY-WIDE-PLAYBACK {"played":true}\n';
const result = {
	status: "passed",
	retry: 0,
	workerIndex: 0,
	stdout: [{ text: line }],
	errors: [],
};
const attempt = {
	projectName: engine,
	expectedStatus: "passed",
	status: "expected",
	results: [result],
};
const spec = { title: journey.title, file: journey.file, tests: [attempt] };
const suite = { file: journey.file, specs: [spec] };
const stats = { expected: 1, skipped: 0, unexpected: 0, flaky: 0 };
const report = { stats, suites: [suite], errors: [] };

test("one isolated pass must supply one matching reading on the first attempt", () => {
	const read = (replace: object) => wideRecord({ ...report, ...replace }, journey, engine);
	expect(read({})).toEqual({ played: true });
	for (const suites of [[], [suite, suite], [{ ...suite, suites: [suite] }]])
		expect(() => read({ suites })).toThrow();
	for (const patch of [{ skipped: 1 }, { unexpected: 1 }, { flaky: 1 }])
		expect(() => read({ stats: { ...stats, ...patch } })).toThrow();
	expect(() => read({ errors: [{}] })).toThrow();
	const check = (patch: object) => read({ suites: [{ ...suite, specs: [{ ...spec, ...patch }] }] });
	for (const patch of [{ title: "other" }, { file: "other" }, { tests: [attempt, attempt] }])
		expect(() => check(patch)).toThrow();
	for (const change of [
		{ projectName: "webkit" },
		{ results: [result, result] },
		...[
			{ retry: 1 },
			{ status: "failed" },
			{ workerIndex: 1 },
			...["", line + line, line.replace("PLAYBACK", "DELIVERY")].map((text) => ({
				stdout: [{ text }],
			})),
		].map((patch) => ({ results: [{ ...result, ...patch }] })),
	])
		expect(() => check({ tests: [{ ...attempt, ...change }] })).toThrow();
});

test("only Chromium repeats the two isolated automatic Saves", () => {
	for (const name of ["chromium", "firefox", "webkit"]) {
		const journeys = wideCases(name);
		expect(journeys.filter(({ file }) => file === "wide-save.spec.ts")).toHaveLength(
			name === "chromium" ? 2 : 0,
		);
	}
});

const clip = wideClips[1];
const browserRSS = {
	intervalMs: 100,
	samples: 2,
	peakBytes: 123,
	sharedPagesCountedPerProcess: true,
};
const play = {
	clip,
	decoder: { baseline: "probably", wide: "probably" },
	played: true,
	timings: { loadMs: 1, resizeMs: 2, seekAndPlayMs: 3 },
	browserRSS,
};
const refusal = { ...play, decoder: { baseline: "", wide: "" }, played: false, timings: null };

test("a measured refusal needs Firefox without either decoder and its own samples", () => {
	checkPlayback(play, clip, engine);
	checkPlayback(refusal, clip, "firefox");
	checkPlayback({ ...play, clip: wideClips[0], browserRSS: null }, wideClips[0], "webkit");
	for (const name of ["chromium", "webkit"])
		expect(() => checkPlayback(refusal, clip, name)).toThrow();
	for (const decoder of [
		{ baseline: "maybe", wide: "" },
		{ baseline: "", wide: "probably" },
	])
		expect(() => checkPlayback({ ...refusal, decoder }, clip, "firefox")).toThrow();
	for (const rss of [null, { ...browserRSS, samples: 1 }, { ...browserRSS, peakBytes: 0 }])
		expect(() => checkPlayback({ ...refusal, browserRSS: rss }, clip, "firefox")).toThrow();
	for (const patch of [{ clip: wideClips[2] }, { timings: null }, { played: false }])
		expect(() => checkPlayback({ ...play, ...patch }, clip, engine)).toThrow();
});

const metadata = {
	commit: "a".repeat(40),
	tree: "b".repeat(40),
	runId: "1",
	job: "linux",
	attempt: "2",
	runnerImage: "ubuntu24",
	runnerVersion: "20261218",
	platform: "linux",
	arch: "arm64",
	browserName: engine,
	bun: "1.4.5",
	playwright: "1.66.0",
	turso: "0.8.4",
	sharp: "0.35.6",
	vips: "8.18.8",
	browserVersion: "160.0",
};
const invocation = crypto.randomUUID();
const common = {
	...metadata,
	invocation,
	worker: 123,
	workerIndex: 0,
	browserPid: 124,
	serverPids: [125, 126],
	unit: 1024,
	serverPeakBytes: 512 * 1024 * 1024,
};
const [save] = wideCases(engine).filter((j) => j.prefix === "GALLERY-WIDE-SAVE");
const saveRecord = {
	...common,
	journey: save.title,
	mode: "landscape",
	build: "shared-video",
	fixture: {
		...clip,
		bytes: 64 * 2 ** 20,
		moovBytes: 4 * 2 ** 20,
		videoSamples: 2760,
		audioSamples: 2317,
	},
	calls: { submits: 1, status: 1, downloads: 1, balance: 3 },
	viewing: "frame presented",
	saveElapsedMs: 123.456,
};
test("isolated Save binds its guarded build, invocation, fixture and fresh processes", () => {
	const check = (patch: object, pids = new Set<number>()) =>
		checkWideJourney({ ...saveRecord, ...patch }, save, metadata, invocation, pids);
	const pids = new Set<number>();
	check({}, pids);
	expect(() => check({}, pids)).toThrow();
	for (const patch of [
		{ commit: metadata.tree },
		{ tree: metadata.commit },
		{ runId: "2" },
		{ attempt: "1" },
		{ job: "mac" },
		{ arch: "x64" },
		{ browserVersion: "2" },
		{ browserName: "firefox" },
		{ workerIndex: 1 },
		{ worker: 124 },
		{ serverPids: [125, 125] },
		{ serverPids: [125] },
		{ invocation: crypto.randomUUID() },
		{ build: "shared-control" },
		{ mode: "portrait" },
		{ fixture: { ...saveRecord.fixture, sha256: wideClips[2].sha256 } },
		{ viewing: "explicit refusal" },
		{ calls: { ...saveRecord.calls, submits: 2 } },
		{ unit: 2 },
		{ serverPeakBytes: null },
		{ saveElapsedMs: 0 },
	])
		expect(() => check(patch)).toThrow();
});
