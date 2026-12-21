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
const records = [
	...wideClips,
	{
		width: 2176,
		height: 960,
		seconds: 11,
		fps: 60,
		sha256: "d2e6221994fe58df4af40ef6a3069d59f4ebd0ccb65da7c98a543940e80bfdb5",
	},
	{
		width: 960,
		height: 2176,
		seconds: 11,
		fps: 60,
		sha256: "d15cb20a593b99d3537c280d9c73081febb45ab75a276a97ddc1fa5f9bc4a0cf",
	},
	{
		width: 1440,
		height: 1440,
		seconds: 11,
		fps: 60,
		sha256: "28b53faf9a1e79f4f0a5b63fa5b81c9a01bc660256decf01a871ebebc5c640ec",
	},
].map((clip, index) => {
	const { width, height, seconds, sha256 } = clip;
	const combined = seconds !== 45;
	const videoSamples = seconds === 11 ? 660 : combined ? 2760 : 1080;
	const audioSamples = seconds === 11 ? 567 : combined ? 2317 : 2111;
	return {
		...source,
		build: "source",
		invocation: `${invocation}/${index}`,
		runner: runner(),
		pid: 100 + index,
		scenario: "verifier",
		profile: index < 8 ? "wide-avc-trial" : index === 10 ? "save-10" : "seedance-pro-avc-trial",
		fixture: {
			...clip,
			bytes: 64 * mib,
			moovBytes: combined ? 4 * mib : 8192,
			videoSamples,
			audioSamples,
			encoding: {
				video: "AVC Constrained Baseline Level 4.2, 8-bit 4:2:0",
				colour: "Limited range, BT.709 matrix, unspecified primaries and transfer in SPS",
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

function changed(fields: Record<string, unknown>, index = 1) {
	return () =>
		checkWideVerifier(
			log(records.with(index, { ...records[index], ...fields })),
			source,
			invocation,
		);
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

test.each([1, 8])("maximum clip %i needs a complete verification and transfer", (index) => {
	const { fixture, video, transfer, maxRSS } = records[index];
	for (const fields of [
		{ scenario: "automaticSave" },
		{ profile: "production" },
		{ fixture: { ...fixture, sha256: records[0].fixture.sha256 } },
		{ fixture: { ...fixture, moovBytes: 4 * mib - 1 } },
		{ fixture: { ...fixture, videoSamples: fixture.videoSamples - 1 } },
		{ fixture: { ...fixture, audioSamples: fixture.audioSamples - 1 } },
		{ fixture: { ...fixture, encoding: { ...fixture.encoding, video: "HEVC" } } },
		{ fixture: { ...fixture, encoding: { ...fixture.encoding, colour: "HDR" } } },
		{ fixture: { ...fixture, encoding: records[0].fixture.encoding } },
		{ fixture: { ...fixture, fps: 24 } },
		{ fixture: { ...fixture, bytes: 63 * mib } },
		{ scratchBytes: 63 * mib },
		{ transfer: { ...transfer, digest: records[0].transfer.digest } },
		{ transfer: { ...transfer, size: 63 * mib } },
		{ video: { ...video, tracks: records[0].video.tracks } },
		{ video: { ...video, width: video.width + 1 } },
		{ video: { ...video, duration: video.duration - 1 } },
		{ maxRSS: { ...maxRSS, after: 128 * mib + 1 } },
	])
		expect(changed(fields, index)).toThrow();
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

test("Pro extremes and ordinary control each need their own profile and complete 11 s measurement", () => {
	expect(() => checkWideVerifier(log(records.slice(0, 8)), source, invocation)).toThrow();
	for (const index of [8, 9, 10]) {
		const { fixture } = records[index];
		const other = records[index === 10 ? 8 : 10];
		for (const fields of [
			{ profile: "wide-avc-trial" },
			{ profile: other.profile },
			{ pid: records[0].pid },
			{ fixture: { ...fixture, seconds: 10 } },
			{ video: other.video },
		])
			expect(changed(fields, index)).toThrow();
	}
});
