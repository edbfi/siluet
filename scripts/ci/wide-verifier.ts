import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { wideClips, type writeWideClip } from "../../tests/fixtures/video/wide-preview";
import type { measureTransfer } from "../gallery/measure-transfer";
import { runner } from "../gallery/text-frame-measurement";
import { positiveDuration, positiveInteger } from "./wide-numbers";
import { wideSource } from "./wide-source";

const mib = 1024 * 1024;
const prefix = "GALLERY-WIDE ";

type Reading = Awaited<ReturnType<typeof measureTransfer>> & {
	fixture: Awaited<ReturnType<typeof writeWideClip>>;
};

export function checkWideClip(clip: (typeof wideClips)[number], row: Reading) {
	const { fixture, stagesMs, maxRSS } = row;
	const { width, height, seconds, sha256 } = clip;
	const combined = seconds === 46;
	const videoSamples = combined ? 2760 : 1080;
	const audioSamples = combined ? 2317 : 2111;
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
	strictEqual(
		fixture.encoding.audio,
		`AAC-LC, mono, 48 kHz, ${combined ? 960 : 1024} PCM samples per access unit`,
	);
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
	strictEqual(lines.length, 8, "Expected eight wide verifier records.");
	strictEqual(wideClips.length, 8);
	strictEqual(new Set(wideClips.map((clip) => clip.sha256)).size, 8);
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
		strictEqual(row.profile, "wide-avc-trial");
		ok(positiveInteger(row.pid) && !pids.has(row.pid), "Missing or reused wide verifier PID.");
		pids.add(row.pid);
		checkWideClip(wideClips[index], row);
		unit ??= row.maxRSS.unit;
		strictEqual(row.maxRSS.unit, unit, "Inconsistent wide verifier RSS units.");
	}
}

if (import.meta.main) {
	const [path, extra] = Bun.argv.slice(2);
	if (!path || extra !== undefined) throw new Error("Run wide-verifier.ts with one log path.");
	checkWideVerifier(await Bun.file(path).text(), wideSource(), process.env.SILUET_WIDE_INVOCATION);
}
