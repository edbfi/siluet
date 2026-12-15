import { createHash } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	extensionCountNote,
	extensionEvidence,
} from "../../src/lib/server/providers/toapis/video/extension-evidence";
import { extensionContract } from "../../src/lib/server/services/queue/contracts/seedance-extension";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import type { ExtensionModel } from "../../src/lib/shared/video-studio/seedance-extension";
import { locate } from "../../tests/fixtures/video/mp4-boxes";
import { fileIdentity, writeTextFrameClip } from "../../tests/fixtures/video/text-frame-mp4";
import type { measureTransfer } from "./measure-transfer";
import { isolated, report } from "./measure-video-save";
import { rssUnit, runner } from "./text-frame-measurement";

const mib = 1024 * 1024;
const clips = [
	[1920, 1080, 960, "12db126df4c06ae3b5eca64fef02563f25078ac156c0ad0ed3208e1b2e80a18a"],
	[1920, 1080, 1024, "285e6c5b8bf43209fb9febe148c9ca0ee7d8b22666a149d451d8a9b83b71c856"],
	[1080, 1920, 960, "806e168033eef074054e999f3af13400a33bdf85e1ec8dc505b16567622e4136"],
	[1080, 1920, 1024, "abdd4b3d4dbacb89b3bd8428021a1af017646f824e438aa712be627a8910aa24"],
] as const;

function digest(value: unknown) {
	return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

// Report the whole extension contract independently of its issued evidence digest.
function candidate(model: ExtensionModel) {
	const contract = extensionContract(model);
	const { save, rowDigest } = contract;
	const evidence = extensionEvidence(model);
	const note = extensionCountNote(model, evidence);
	if (
		!note ||
		digest({ evidence, note }) !== rowDigest ||
		save.seconds !== 30 ||
		save.basis !== "provider"
	)
		throw new Error("Missing M8a provider Save terms.");
	return { model, save, rowDigest, digest: digest(contract) };
}

export async function measureM8a(script: string) {
	const unit = await rssUnit();
	for (const model of ["seedance-2-5", "seedance-2-5-flash"] as const) {
		const terms = candidate(model);
		for (const [width, height, frameLength, sha256] of clips) {
			const directory = await mkdtemp(join(tmpdir(), "siluet-m8a-verifier-"));
			try {
				const path = join(directory, "fixture.mp4");
				const shape = { width, height, seconds: 31, fps: 60 } as const;
				const fixture = await writeTextFrameClip(path, shape, { frameLength });
				const headers = Buffer.from(await Bun.file(path).slice(0, 48).arrayBuffer());
				if (
					fixture.sha256 !== sha256 ||
					fixture.bytes !== 64 * mib ||
					locate(headers, "moov")[0].size !== 4 * mib
				)
					throw new Error("Unexpected M8a fixture or movie size.");
				const observed: Awaited<ReturnType<typeof measureTransfer>> = JSON.parse(
					await isolated(script, "--measure-m8a", path, String(unit), String(terms.save.seconds)),
				);
				const { video, transfer, scratchBytes, maxRSS } = observed;
				// Re-read the actual download outside the measured process.
				const downloaded = `${path}.download`;
				const saved = await fileIdentity(downloaded);
				if (
					video.width !== width ||
					video.height !== height ||
					video.duration !== 31 ||
					video.tracks.length !== 2 ||
					video.tracks[0]?.type !== "video" ||
					video.tracks[0].samples !== 1860 ||
					video.tracks[1]?.type !== "audio" ||
					video.tracks[1].samples !== (frameLength === 960 ? 1567 : 1471) ||
					transfer.digest !== sha256 ||
					saved.sha256 !== sha256 ||
					transfer.size !== fixture.bytes ||
					scratchBytes !== fixture.bytes ||
					!Number.isSafeInteger(maxRSS.after) ||
					maxRSS.after <= 0
				)
					throw new Error("M8a transfer, verified tracks or peak RSS differ from expectations.");
				await report(
					`GALLERY-M8A ${JSON.stringify({
						runner: runner(),
						commit: process.env.GITHUB_SHA ?? null,
						...terms,
						scenario: "verifier",
						fixture: { ...fixture, frameLength },
						...observed,
						allocatedBytes: {
							fixture: (await stat(path)).blocks * 512,
							download: (await stat(downloaded)).blocks * 512,
						},
					})}`,
				);
				// Existing G14 verifier ceiling only. No M8a calibration yet.
				if (maxRSS.after > 128 * mib) throw new Error("M8a exceeded the 128 MiB verifier ceiling.");
			} finally {
				await rm(directory, { recursive: true, force: true });
			}
		}
	}
}
