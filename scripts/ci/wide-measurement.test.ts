import { expect, test } from "bun:test";
import { seedanceProClips } from "../../tests/fixtures/video/seedance-pro";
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

test("only Chromium repeats the isolated automatic Saves, and every engine plays both Pro extremes", () => {
	for (const name of ["chromium", "firefox", "webkit"]) {
		const journeys = wideCases(name);
		const chromium = name === "chromium";
		expect(journeys).toHaveLength(chromium ? 26 : 17);
		expect(new Set(journeys.map(({ title }) => title)).size).toBe(journeys.length);
		for (const file of ["wide-save.spec.ts", "seedance-pro-save.spec.ts"])
			expect(journeys.filter((j) => j.file === file)).toHaveLength(chromium ? 2 : 0);
		const pro: string[] = journeys.filter((j) => j.clip?.seconds === 11).map(({ title }) => title);
		expect(pro).toEqual([
			"Gallery plays 2176 × 960 for 11s without a provider key",
			"Gallery plays 960 × 2176 for 11s without a provider key",
			...(chromium
				? ["Seedance Pro automatic Save landscape", "Seedance Pro automatic Save portrait"]
				: []),
		]);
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

type Clip = ReturnType<typeof wideCases>[number]["clip"];
function checkPlayback(data: object, expected: Clip, browserName: string) {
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

test.each(["landscape", "portrait"] as const)(
	"Pro %s playback is measured in every engine under the wide browser limit",
	(mode) => {
		const expected = seedanceProClips[mode];
		const peakBytes = wideCeilingsMiB[`playback.${mode}.browser`] * 2 ** 20;
		const good = { ...play, clip: expected, browserRSS: { ...browserRSS, peakBytes } };
		for (const name of ["chromium", "firefox", "webkit"]) {
			checkPlayback(good, expected, name);
			const over = { ...browserRSS, peakBytes: peakBytes + 1 };
			expect(() => checkPlayback({ ...good, browserRSS: over }, expected, name)).toThrow(
				/exceeded/,
			);
			for (const patch of [
				// An unmeasured Pro playback must never pass as a short clip would.
				{ browserRSS: null },
				{ browserRSS: { ...browserRSS, peakBytes, samples: 1 } },
				{ clip: { ...expected, seconds: 46 } },
				{ clip: seedanceProClips.control },
				{ build: "seedance-pro-candidate" },
				{ timings: null },
				{ played: false },
			])
				expect(() => checkPlayback({ ...good, ...patch }, expected, name)).toThrow();
		}
		expect(() => checkPlayback({ ...refusal, clip: expected }, expected, "firefox")).toThrow(
			/No Linux calibration/,
		);
	},
);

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

test.each(["landscape", "portrait"] as const)(
	"Pro %s Save needs its own build, 11 s fixture and balance count",
	(mode) => {
		const [pro] = wideCases(engine).filter(
			({ file, title }) => file === "seedance-pro-save.spec.ts" && title.endsWith(mode),
		);
		const limit = wideCeilingsMiB[`save.${mode}.server`] * 2 ** 20;
		const fixture = {
			...seedanceProClips[mode],
			bytes: 64 * 2 ** 20,
			moovBytes: 4 * 2 ** 20,
			videoSamples: 660,
			audioSamples: 567,
		};
		const record = {
			...saveRecord,
			journey: pro.title,
			mode,
			build: "seedance-pro-candidate",
			fixture,
			calls: { submits: 1, status: 1, downloads: 1, balance: 2 },
			serverPeakBytes: limit,
		};
		const check = (patch: object, pids = new Set<number>()) =>
			checkWideJourney({ ...record, ...patch }, pro, metadata, invocation, pids);
		const pids = new Set<number>();
		check({}, pids);
		expect(() => check({}, pids)).toThrow(/fresh/);
		expect(() => check({ serverPeakBytes: limit + 1 })).toThrow(/exceeded/);
		for (const patch of [
			{ serverPeakBytes: undefined },
			{ serverPeakBytes: 0 },
			{ build: "shared-video" },
			{ mode: mode === "landscape" ? "portrait" : "landscape" },
			{ journey: save.title },
			{ fixture: { ...fixture, videoSamples: 2760 } },
			{ fixture: { ...fixture, audioSamples: 2317 } },
			{ fixture: { ...fixture, seconds: 46 } },
			{ fixture: { ...fixture, sha256: seedanceProClips.control.sha256 } },
			{ calls: { ...record.calls, balance: 3 } },
			{ calls: { ...record.calls, balance: 1 } },
			{ calls: { ...record.calls, status: 2 } },
			{ calls: { ...record.calls, downloads: 2 } },
			{ calls: { ...record.calls, submits: 2 } },
			{ viewing: "explicit refusal" },
		])
			expect(() => check(patch)).toThrow();
		// The HappyWan rows keep their own counts.
		expect(() =>
			checkWideJourney(
				{ ...saveRecord, calls: { ...saveRecord.calls, balance: 2 } },
				save,
				metadata,
				invocation,
				new Set(),
			),
		).toThrow();
	},
);
