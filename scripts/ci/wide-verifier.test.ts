import { expect, test } from "bun:test";
import { wideClips } from "../../tests/fixtures/video/wide-preview";
import { runner } from "../gallery/text-frame-measurement";
import { checkWideVerifier } from "./wide-verifier";

const mib = 1024 * 1024;
const source = {
	commit: "a".repeat(40),
	tree: "b".repeat(40),
	runId: "123",
	attempt: "1",
	runnerImage: "ubuntu24",
	runnerVersion: "20261218",
	job: "linux",
};
const invocation = crypto.randomUUID();
const records = wideClips.map((clip, index) => {
	const { width, height, seconds, sha256 } = clip;
	const combined = seconds === 46;
	const videoSamples = combined ? 2760 : 1080;
	const audioSamples = combined ? 2317 : 2111;
	return {
		...source,
		build: "source",
		invocation: `${invocation}/${index}`,
		runner: runner(),
		pid: 100 + index,
		scenario: "verifier",
		profile: "wide-avc-trial",
		fixture: {
			...clip,
			bytes: 64 * mib,
			moovBytes: combined ? 4 * mib : 8192,
			videoSamples,
			audioSamples,
			encoding: {
				audio: `AAC-LC, mono, 48 kHz, ${combined ? 960 : 1024} PCM samples per access unit`,
			},
		},
		scratchBytes: 64 * mib,
		transfer: { size: 64 * mib, digest: sha256 },
		video: {
			width,
			height,
			duration: seconds,
			tracks: [
				{ type: "video", samples: videoSamples },
				{ type: "audio", samples: audioSamples },
			],
		},
		stagesMs: { download: 1.5, verify: 2, total: 3.5 },
		maxRSS: { unit: 1024, before: 32 * mib, downloadPeak: 64 * mib, after: 128 * mib },
	};
});

function log(rows = records) {
	return rows.map((row) => `GALLERY-WIDE ${JSON.stringify(row)}\n`).join("");
}

function changed(fields: Record<string, unknown>) {
	return () =>
		checkWideVerifier(log(records.with(1, { ...records[1], ...fields })), source, invocation);
}

test("wide qualification needs one record per pinned clip and fresh verifier process", () => {
	checkWideVerifier(log(), source, invocation);
	for (const text of ["", log(records.slice(1)), log() + log(), log().replace("GALLERY-WIDE ", "")])
		expect(() => checkWideVerifier(text, source, invocation)).toThrow();
	expect(changed({ ...records[0], pid: 101 })).toThrow();
	for (const pid of [0, 100, 1.1, null]) expect(changed({ pid })).toThrow();
});

test("wide qualification binds every record to this checkout, runner and attempt", () => {
	for (const field of Object.keys(source)) expect(changed({ [field]: "stale" })).toThrow();
	for (const field of Object.keys(runner()))
		expect(changed({ runner: { ...runner(), [field]: "stale" } })).toThrow();
	expect(changed({ tree: undefined })).toThrow();
	expect(changed({ invocation: records[0].invocation })).toThrow();
	expect(changed({ build: "ordinary" })).toThrow();
});

test("wide qualification rejects incorrect verifier workloads and incomplete transfers", () => {
	const { fixture, video, transfer } = records[1];
	for (const fields of [
		{ scenario: "automaticSave" },
		{ profile: "production" },
		{ fixture: { ...fixture, sha256: records[0].fixture.sha256 } },
		{ fixture: { ...fixture, moovBytes: 4 * mib - 1 } },
		{ fixture: { ...fixture, audioSamples: 2316 } },
		{ fixture: { ...fixture, encoding: records[0].fixture.encoding } },
		{ fixture: { ...fixture, fps: 24 } },
		{ fixture: { ...fixture, bytes: 63 * mib } },
		{ scratchBytes: 63 * mib },
		{ transfer: { ...transfer, digest: records[0].transfer.digest } },
		{ transfer: { ...transfer, size: 63 * mib } },
		{ video: { ...video, tracks: records[0].video.tracks } },
		{ video: { ...video, width: video.height } },
		{ video: { ...video, duration: 45 } },
	])
		expect(changed(fields)).toThrow();
});

test("wide qualification enforces positive stage timings and calibrated peaks through 128 MiB", () => {
	const { stagesMs, maxRSS } = records[1];
	for (const field of Object.keys(stagesMs))
		expect(changed({ stagesMs: { ...stagesMs, [field]: 0 } })).toThrow();
	expect(changed({ stagesMs: { ...stagesMs, total: 1 } })).toThrow();
	for (const values of [
		{ unit: 1000 },
		{ unit: 1 },
		{ before: 0 },
		{ downloadPeak: 1 },
		{ after: null },
		{ after: 128 * mib + 1 },
	])
		expect(changed({ maxRSS: { ...maxRSS, ...values } })).toThrow();
	checkWideVerifier(
		log(records.map((row) => ({ ...row, maxRSS: { ...maxRSS, unit: 1 } }))),
		source,
		invocation,
	);
});
