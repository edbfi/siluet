// bun scripts/gallery/measure-happywan-verifier.ts
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadVideo } from "../../src/lib/server/services/video-media/download";
import { saveProfile, type VideoProfile } from "../../src/lib/server/services/video-media/limits";
import { verifyVideoFile } from "../../src/lib/server/services/video-media/verify-video";

async function measureTransfer(path: string, unit: number, profile: VideoProfile) {
	const downloaded = `${path}.download`;
	const fixture = Bun.file(path);
	const peak = () => process.resourceUsage().maxRSS * unit;
	const before = peak();
	const started = performance.now();
	const transfer = await downloadVideo(
		{ url: "https://images.example.org/happywan.mp4", fallback: null },
		downloaded,
		{
			resolve: async () => "93.184.216.34",
			request: async () =>
				new Response(fixture.stream(), { headers: { "content-length": String(fixture.size) } }),
		},
	);
	const transferred = performance.now();
	const downloadPeak = peak();
	if (transfer.size !== fixture.size) throw new Error("Incomplete qualification fixture transfer.");
	const video = await verifyVideoFile(downloaded, profile);
	const verified = performance.now();
	return {
		scratchBytes: Bun.file(downloaded).size,
		transfer,
		video,
		maxRSS: { unit, before, downloadPeak, after: peak() },
		stagesMs: {
			download: transferred - started,
			verify: verified - transferred,
			total: verified - started,
		},
	};
}

const [mode, path, unit] = Bun.argv.slice(2);
if (mode === "--measure" && path && (unit === "1" || unit === "1024")) {
	console.log(JSON.stringify(await measureTransfer(path, Number(unit), saveProfile(45))));
} else if (mode === undefined) {
	// Keep fixture creation and RSS calibration out of each measured process.
	const { happyWanClips } = await import("../../tests/fixtures/video/happywan");
	const { writeTextFrameClip } = await import("../../tests/fixtures/video/text-frame-mp4");
	const { textFrameBudget } = await import(
		"../../src/lib/server/providers/poyo/text-frame-calibrations"
	);
	const { isolated, report } = await import("./measure-video-save");
	const { rssUnit, runner } = await import("./text-frame-measurement");
	const ceiling = 128 * 1024 * 1024;
	// JSON {linuxArm64, macOSArm64} with each runner's largest peakBytes across the four fixtures.
	const peaks = process.env.SILUET_HAPPYWAN_VERIFIER_PEAKS;
	const budgetBytes = peaks === undefined ? ceiling : textFrameBudget(JSON.parse(peaks));
	if (budgetBytes > ceiling) throw new Error("HappyWan calibration exceeds 128 MiB.");
	const unit = await rssUnit();
	for (const [kind, shape] of Object.entries(happyWanClips)) {
		const directory = await mkdtemp(join(tmpdir(), "happywan-verifier-"));
		try {
			const path = join(directory, "fixture.mp4");
			const fixture = await writeTextFrameClip(path, shape);
			const observed: Awaited<ReturnType<typeof measureTransfer>> = JSON.parse(
				await isolated(import.meta.path, "--measure", path, String(unit)),
			);
			const { video, transfer, scratchBytes, maxRSS } = observed;
			if (
				video.width !== shape.width ||
				video.height !== shape.height ||
				video.duration !== shape.seconds ||
				video.tracks.length !== 2 ||
				video.tracks[0].type !== "video" ||
				video.tracks[0].samples !== fixture.videoSamples ||
				video.tracks[1].type !== "audio" ||
				video.tracks[1].samples !== fixture.audioSamples ||
				transfer.digest !== fixture.sha256 ||
				scratchBytes !== fixture.bytes
			)
				throw new Error("HappyWan transfer or verified metadata differs from fixture.");
			const peakBytes = maxRSS.after;
			if (!Number.isSafeInteger(peakBytes) || peakBytes <= 0) throw new Error("Missing maxRSS.");
			await report(
				`GALLERY-HAPPYWAN ${JSON.stringify({
					runner: runner(),
					commit: process.env.GITHUB_SHA ?? null,
					scenario: "verifier",
					kind,
					control: kind === "control",
					fixture,
					peakBytes,
					budgetBytes,
					calibrated: peaks !== undefined,
					...observed,
				})}`,
			);
			if (peakBytes > budgetBytes)
				throw new Error(`HappyWan ${kind} exceeded the ${budgetBytes}-byte verifier ceiling.`);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}
} else throw new Error("Run measure-happywan-verifier.ts with no arguments.");
