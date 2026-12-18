import { expect, test } from "bun:test";
import { browserRSS, common, invocation, metadata } from "../../tests/fixtures/video/wide-journey";
import { wideClips } from "../../tests/fixtures/video/wide-preview";
import figures from "../gallery/h3-figures.json";
import { checkWideJourney, wideCases, wideRecord } from "./wide-measurement";
import { wideCeilingsMiB } from "./wide-memory";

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
const browserLimit = wideCeilingsMiB["playback.landscape.browser"] * 2 ** 20;
const play = {
	clip,
	decoder: { baseline: "probably", wide: "probably" },
	played: true,
	timings: { loadMs: 1, resizeMs: 2, seekAndPlayMs: 3 },
	browserRSS: { ...browserRSS, peakBytes: browserLimit },
};
const refusal = { ...play, decoder: { baseline: "", wide: "" }, played: false, timings: null };

function checkPlayback(data: object, expected: (typeof wideClips)[number], browserName: string) {
	const [playback] = wideCases(browserName).filter(
		(j) => j.prefix === "GALLERY-WIDE-PLAYBACK" && j.clip === expected,
	);
	checkWideJourney(
		{ ...common, browserName, journey: playback.title, build: "ordinary", ...data },
		playback,
		{ ...metadata, browserName },
		invocation,
		new Set(),
	);
}

test("playback enforces its browser limit and a refusal needs its own calibration", () => {
	checkPlayback(play, clip, engine);
	expect(() =>
		checkPlayback(
			{ ...play, browserRSS: { ...browserRSS, peakBytes: browserLimit + 1 } },
			clip,
			engine,
		),
	).toThrow(/exceeded/);
	expect(() => checkPlayback(refusal, clip, "firefox")).toThrow(/No Linux calibration/);
	const shortRefusal = { ...refusal, clip: wideClips[0], browserRSS: null };
	checkPlayback(shortRefusal, wideClips[0], "firefox");
	checkPlayback({ ...play, clip: wideClips[0], browserRSS: null }, wideClips[0], "webkit");
	for (const name of ["chromium", "webkit"])
		expect(() => checkPlayback(shortRefusal, wideClips[0], name)).toThrow();
	for (const decoder of [
		{ baseline: "maybe", wide: "" },
		{ baseline: "", wide: "probably" },
	])
		expect(() => checkPlayback({ ...shortRefusal, decoder }, wideClips[0], "firefox")).toThrow();
	for (const rss of [null, { ...browserRSS, samples: 1 }, { ...browserRSS, peakBytes: 0 }])
		expect(() => checkPlayback({ ...play, browserRSS: rss }, clip, engine)).toThrow();
	for (const patch of [
		{ build: "shared-video" },
		{ clip: wideClips[2] },
		{ timings: null },
		{ played: false },
	])
		expect(() => checkPlayback({ ...play, ...patch }, clip, engine)).toThrow();
});

test("four complete range streams must overlap export and release the cancelled reservation", () => {
	const [delivery] = wideCases(engine).filter((j) => j.prefix === "GALLERY-WIDE-DELIVERY");
	const bytes = 64 * 2 ** 20;
	const sample = {
		...common,
		journey: delivery.title,
		build: "ordinary",
		clip,
		serverPids: [125],
		unit: 1024,
		serverPeakBytes: wideCeilingsMiB["streams.landscape.server"] * 2 ** 20,
		reserved: [bytes, bytes, bytes, bytes],
		reservedBytes: 4 * bytes,
		admitted: [bytes],
		abandonedReservationBytes: bytes,
		cancelledAtBytes: 1,
		deliveredBytes: 4 * bytes,
		delivered: Array.from({ length: 4 }, () => ({ bytes, sha256: clip.sha256 })),
		offsets: [1, 2, 3, bytes - 1],
		exportBytes: figures.exportBytes,
		exportSha256: figures.exportSha256,
		overlapBytes: 65536,
		exportMs: 1.5,
		elapsedMs: 2,
	};
	const check = (patch: object) =>
		checkWideJourney({ ...sample, ...patch }, delivery, metadata, invocation, new Set());
	check({});
	expect(() => check({ serverPeakBytes: sample.serverPeakBytes + 1 })).toThrow(/exceeded/);
	for (const patch of [
		{ reserved: [bytes, bytes, bytes] },
		{ reservedBytes: 3 * bytes },
		{ admitted: [] },
		{ abandonedReservationBytes: 0 },
		{ cancelledAtBytes: bytes },
		{ deliveredBytes: 3 * bytes },
		{ delivered: sample.delivered.slice(1) },
		{ delivered: [...sample.delivered.slice(0, 3), { bytes, sha256: wideClips[2].sha256 }] },
		{ offsets: [1, 2, 3, 0] },
		{ offsets: [1, 2, 3, bytes] },
		{ exportBytes: bytes },
		{ exportSha256: clip.sha256 },
		{ overlapBytes: 0 },
		{ overlapBytes: figures.exportBytes },
		{ exportMs: 3 },
	])
		expect(() => check(patch)).toThrow();
});

const [save] = wideCases(engine).filter((j) => j.prefix === "GALLERY-WIDE-SAVE");
const saveRecord = {
	...common,
	journey: save.title,
	unit: 1024,
	serverPeakBytes: wideCeilingsMiB["save.landscape.server"] * 2 ** 20,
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
	expect(() => check({ serverPeakBytes: saveRecord.serverPeakBytes + 1 })).toThrow(/exceeded/);
	expect(() => check({}, pids)).toThrow();
	for (const patch of [
		{ commit: metadata.tree },
		{ tree: metadata.commit },
		{ runId: "2" },
		{ attempt: "1" },
		{ job: "mac" },
		{ arch: "arm64" },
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
