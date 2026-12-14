// bun scripts/gallery/measure-happywan-verifier.ts
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveProfile } from "../../src/lib/server/services/video-media/limits";
import { measureTransfer } from "./measure-transfer";

const [mode, path, unit] = Bun.argv.slice(2);
if (mode === "--measure" && path && (unit === "1" || unit === "1024")) {
	console.log(JSON.stringify(await measureTransfer(path, Number(unit), saveProfile(45))));
} else if (mode === undefined) {
	// Keep fixture creation and RSS calibration out of each measured process.
	const { happyWanClips } = await import("../../tests/fixtures/video/happywan");
	const { writeTextFrameClip } = await import("../../tests/fixtures/video/text-frame-mp4");
	const { happyWanControl, reportHappyWan } = await import("./happywan-measurement");
	happyWanControl();
	const { isolated } = await import("./measure-video-save");
	const { rssUnit } = await import("./text-frame-measurement");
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
			await reportHappyWan("verifier", kind, fixture, maxRSS.after, observed);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}
} else throw new Error("Run measure-happywan-verifier.ts with no arguments.");
