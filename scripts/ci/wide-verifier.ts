import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { seedanceProClips } from "../../tests/fixtures/video/seedance-pro";
import { wideClips, type writeWideClip } from "../../tests/fixtures/video/wide-preview";
import type { measureTransfer } from "../gallery/measure-transfer";
import { runner } from "../gallery/text-frame-measurement";
import { positiveDuration, positiveInteger } from "./wide-numbers";
import { wideSource } from "./wide-source";

const mib = 1024 * 1024;
const prefix = "GALLERY-WIDE ";

export function wideVerifierCases() {
	const cases = [
		...wideClips.map((clip) => ({ clip, profile: "wide-avc-trial" })),
		{ clip: seedanceProClips.landscape, profile: "seedance-pro-avc-trial" },
		{ clip: seedanceProClips.portrait, profile: "seedance-pro-avc-trial" },
		{ clip: seedanceProClips.control, profile: "save-10" },
	] as const;
	strictEqual(wideClips.length, 8);
	strictEqual(cases.length, 11);
	strictEqual(new Set(cases.map(({ clip }) => clip.sha256)).size, cases.length);
	return cases;
}

const samples = {
	11: { videoSamples: 660, audioSamples: 567 },
	45: { videoSamples: 1080, audioSamples: 2111 },
	46: { videoSamples: 2760, audioSamples: 2317 },
};

type Reading = Awaited<ReturnType<typeof measureTransfer>> & {
	profile: string;
	fixture: Awaited<ReturnType<typeof writeWideClip>>;
};

export function checkWideClip(
	{ clip, profile }: ReturnType<typeof wideVerifierCases>[number],
	row: Reading,
) {
	const { fixture, stagesMs, maxRSS } = row;
	const { width, height, seconds, sha256 } = clip;
	const combined = seconds !== 45;
	const { videoSamples, audioSamples } = samples[seconds];
	strictEqual(row.profile, profile);
	strictEqual(fixture.width, width);
	strictEqual(fixture.height, height);
	strictEqual(fixture.seconds, seconds);
	strictEqual(fixture.fps, combined ? 60 : 24);
	strictEqual(fixture.sha256, sha256);
	strictEqual(fixture.bytes, 64 * mib);
	ok(positiveInteger(fixture.moovBytes) && fixture.moovBytes <= 4 * mib);
	if (combined) strictEqual(fixture.moovBytes, 4 * mib);
	strictEqual(fixture.videoSamples, videoSamples);
	strictEqual(fixture.audioSamples, audioSamples);
	deepStrictEqual(fixture.encoding, {
		video: "AVC Constrained Baseline Level 4.2, 8-bit 4:2:0",
		audio: `AAC-LC, mono, 48 kHz, ${combined ? 960 : 1024} PCM samples per access unit`,
		colour: "Limited range, BT.709 matrix, unspecified primaries and transfer in SPS",
	});
	deepStrictEqual(row.transfer, { size: fixture.bytes, digest: sha256 });
	strictEqual(row.scratchBytes, fixture.bytes);
	deepStrictEqual(row.video, {
		width,
		height,
		duration: seconds,
		tracks: [
			{ type: "video", samples: videoSamples },
			{ type: "audio", samples: audioSamples },
		],
	});

	const { download, verify, total } = stagesMs;
	ok(
		[download, verify, total].every(positiveDuration) &&
			Math.abs(download + verify - total) <= 0.000001,
		"Invalid wide verifier stage times.",
	);
	const { unit, before, downloadPeak, after } = maxRSS;
	ok(
		(unit === 1 || unit === 1024) &&
			[before, downloadPeak, after].every(positiveInteger) &&
			before <= downloadPeak &&
			downloadPeak <= after,
		"Invalid wide verifier RSS.",
	);
	ok(after <= 128 * mib, "Wide preview exceeded the 128 MiB verifier ceiling.");
}

export function checkWideVerifier(
	log: string,
	source: ReturnType<typeof wideSource>,
	invocation: string | undefined,
) {
	ok(invocation, "Missing wide verifier invocation.");
	const lines = log.trimEnd().split("\n");
	const verifierCases = wideVerifierCases();
	strictEqual(lines.length, verifierCases.length, "Expected one record per wide verifier fixture.");
	const pids = new Set<number>();
	const expectedRunner = runner();
	let unit: number | undefined;
	for (const [index, line] of lines.entries()) {
		ok(line.startsWith(prefix), "Missing wide verifier record.");
		const row = JSON.parse(line.slice(prefix.length));
		for (const [field, value] of Object.entries(source))
			strictEqual(row[field], value, `Wrong wide verifier ${field}.`);
		strictEqual(row.invocation, `${invocation}/${index}`);
		strictEqual(row.build, "source");
		deepStrictEqual(row.runner, expectedRunner);
		strictEqual(row.scenario, "verifier");
		ok(positiveInteger(row.pid) && !pids.has(row.pid), "Missing or reused wide verifier PID.");
		pids.add(row.pid);
		checkWideClip(verifierCases[index], row);
		unit ??= row.maxRSS.unit;
		strictEqual(row.maxRSS.unit, unit, "Inconsistent wide verifier RSS units.");
	}
}

if (import.meta.main) {
	const [path, extra] = Bun.argv.slice(2);
	if (!path || extra !== undefined) throw new Error("Run wide-verifier.ts with one log path.");
	checkWideVerifier(await Bun.file(path).text(), wideSource(), process.env.SILUET_WIDE_INVOCATION);
}
