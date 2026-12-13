// bun scripts/gallery/measure-c2-verifier.ts
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveProfile } from "../../src/lib/server/services/video-media/limits";
import { measureTransfer } from "./measure-transfer";

const [mode, path, unit] = Bun.argv.slice(2);
if (mode === "--measure" && path && (unit === "1" || unit === "1024")) {
	console.log(
		JSON.stringify(await measureTransfer(path, Number(unit), saveProfile(30, undefined, "bt709"))),
	);
} else if (mode === undefined) {
	// Keep fixture construction, catalog projections and calibration out of the measured process.
	const { c2Cases, writeC2Measurement } = await import("../../tests/fixtures/video/c2-measurement");
	const { isolated } = await import("./measure-video-save");
	const { rssUnit } = await import("./text-frame-measurement");
	const { reportC2 } = await import("./c2-measurement");
	const unit = await rssUnit();
	for (const kind of c2Cases) {
		const directory = await mkdtemp(join(tmpdir(), "siluet-c2-verifier-"));
		try {
			const path = join(directory, "fixture.mp4");
			const fixture = await writeC2Measurement(path, kind);
			const observed: Awaited<ReturnType<typeof measureTransfer>> = JSON.parse(
				await isolated(import.meta.path, "--measure", path, String(unit)),
			);
			const { video, transfer, scratchBytes, maxRSS } = observed;
			if (
				video.width !== fixture.width ||
				video.height !== fixture.height ||
				video.codec !== "hevc-main10" ||
				video.colour !== "bt709" ||
				video.duration !== fixture.seconds ||
				video.tracks.length !== 2 ||
				video.tracks[0].type !== "video" ||
				video.tracks[0].samples !== fixture.videoSamples ||
				video.tracks[1].type !== "audio" ||
				video.tracks[1].samples !== fixture.audioSamples ||
				transfer.digest !== fixture.sha256 ||
				scratchBytes !== fixture.bytes
			)
				throw new Error("C2 transfer or verified metadata differs from fixture.");
			await reportC2("verifier", fixture, maxRSS.after, observed);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}
} else throw new Error("Run measure-c2-verifier.ts with no arguments.");
