// bun scripts/gallery/measure-wide.ts
import { deepStrictEqual, strictEqual } from "node:assert";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { happyWanPreviewTrial } from "../../src/lib/server/services/video-media/limits";
import { measureTransfer } from "./measure-transfer";

const mib = 1024 * 1024;

async function measureWide() {
	// Keep fixture creation, RSS calibration and the download re-read out of the measured child.
	const { locate } = await import("../../tests/fixtures/video/mp4-boxes");
	const { fileIdentity } = await import("../../tests/fixtures/video/text-frame-mp4");
	const { wideClips, writeWideClip } = await import("../../tests/fixtures/video/wide-preview");
	const { isolated, report } = await import("./measure-video-save");
	const { rssUnit, runner } = await import("./text-frame-measurement");
	const unit = await rssUnit();
	const maxima = new Set<string>();
	strictEqual(wideClips.length, 8);
	strictEqual(new Set(wideClips.map((clip) => clip.sha256)).size, 8);
	for (const clip of wideClips) {
		const directory = await mkdtemp(join(tmpdir(), "siluet-wide-verifier-"));
		try {
			const path = join(directory, "fixture.mp4");
			const fixture = await writeWideClip(path, clip);
			const { width, height, seconds, sha256 } = clip;
			const combined = seconds === 46;
			const headers = Buffer.from(await Bun.file(path).slice(0, 48).arrayBuffer());
			strictEqual(fixture.bytes, 64 * mib);
			strictEqual(fixture.moovBytes, locate(headers, "moov")[0].size);
			if (combined) {
				maxima.add(`${width}x${height}`);
				strictEqual(fixture.moovBytes, 4 * mib);
			}
			strictEqual(fixture.seconds, combined ? 46 : 45);
			strictEqual(fixture.fps, combined ? 60 : 24);
			strictEqual(fixture.videoSamples, combined ? 2760 : 1080);
			strictEqual(fixture.audioSamples, combined ? 2317 : 2111);

			const observed: Awaited<ReturnType<typeof measureTransfer>> = JSON.parse(
				await isolated(import.meta.path, "--measure", path, String(unit)),
			);
			const downloaded = `${path}.download`;
			deepStrictEqual(await fileIdentity(downloaded), { bytes: fixture.bytes, sha256 });
			deepStrictEqual(observed.transfer, { size: fixture.bytes, digest: sha256 });
			strictEqual(observed.scratchBytes, fixture.bytes);
			deepStrictEqual(observed.video, {
				width,
				height,
				duration: seconds,
				tracks: [
					{ type: "video", samples: fixture.videoSamples },
					{ type: "audio", samples: fixture.audioSamples },
				],
			});
			strictEqual(observed.maxRSS.unit, unit);
			const { after } = observed.maxRSS;
			if (!Number.isSafeInteger(after) || after <= 0)
				throw new Error("Missing wide verifier peak RSS.");
			await report(
				`GALLERY-WIDE ${JSON.stringify({
					runner: runner(),
					commit: process.env.GITHUB_SHA ?? null,
					scenario: "verifier",
					profile: happyWanPreviewTrial.kind,
					fixture,
					...observed,
					allocatedBytes: {
						fixture: (await stat(path)).blocks * 512,
						download: (await stat(downloaded)).blocks * 512,
					},
				})}`,
			);
			if (after > 128 * mib) throw new Error("Wide preview exceeded the 128 MiB verifier ceiling.");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}
	deepStrictEqual(maxima, new Set(["2206x946", "946x2206"]));
}

if (import.meta.main) {
	const [mode, path, unit, extra] = Bun.argv.slice(2);
	if (mode === undefined) {
		await measureWide();
	} else if (
		mode === "--measure" &&
		path &&
		(unit === "1" || unit === "1024") &&
		extra === undefined
	) {
		const observed = await measureTransfer(path, Number(unit), happyWanPreviewTrial);
		console.log(JSON.stringify({ pid: process.pid, ...observed }));
	} else throw new Error("Run measure-wide.ts with no arguments.");
}
