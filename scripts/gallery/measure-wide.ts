// bun scripts/gallery/measure-wide.ts [--qualification]
import { deepStrictEqual, strictEqual } from "node:assert";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	happyWanPreviewTrial,
	saveProfile,
	seedanceProPreviewTrial,
} from "../../src/lib/server/services/video-media/limits";
import { wideSource } from "../ci/wide-source";
import { measureTransfer } from "./measure-transfer";

// Both frozen trials use the same kind. Select and report the exact profile in the child.
export function verifierProfile(name: string) {
	switch (name) {
		case "wide-avc-trial":
			return happyWanPreviewTrial;
		case "seedance-pro-avc-trial":
			return seedanceProPreviewTrial;
		case "save-10":
			return saveProfile(10);
		default:
			throw new Error("Unknown wide verifier profile.");
	}
}

async function measureWide(qualification: boolean) {
	const source = qualification ? wideSource() : { commit: process.env.GITHUB_SHA ?? null };
	const invocation = process.env.SILUET_WIDE_INVOCATION;
	if (qualification && !invocation) throw new Error("Missing wide verifier invocation.");
	// Keep fixture creation, RSS calibration and the download re-read out of the measured child.
	const { locate } = await import("../../tests/fixtures/video/mp4-boxes");
	const { fileIdentity } = await import("../../tests/fixtures/video/text-frame-mp4");
	const { writeWideClip } = await import("../../tests/fixtures/video/wide-preview");
	const { checkWideClip, wideVerifierCases } = await import("../ci/wide-verifier");
	const { isolated, report } = await import("./measure-video-save");
	const { rssUnit, runner } = await import("./text-frame-measurement");
	const unit = await rssUnit();
	const maxima = new Set<string>();
	for (const [index, measurement] of wideVerifierCases().entries()) {
		const { clip, profile } = measurement;
		const directory = await mkdtemp(join(tmpdir(), "siluet-wide-verifier-"));
		try {
			const path = join(directory, "fixture.mp4");
			const fixture = await writeWideClip(path, clip);
			const { width, height, seconds, sha256 } = clip;
			const headers = Buffer.from(await Bun.file(path).slice(0, 48).arrayBuffer());
			strictEqual(fixture.moovBytes, locate(headers, "moov")[0].size);
			if (seconds !== 45) maxima.add(`${width}x${height}`);

			const observed: Awaited<ReturnType<typeof measureTransfer>> & { profile: string } =
				JSON.parse(await isolated(import.meta.path, "--measure", path, String(unit), profile));
			const downloaded = `${path}.download`;
			deepStrictEqual(await fileIdentity(downloaded), { bytes: fixture.bytes, sha256 });
			strictEqual(observed.maxRSS.unit, unit);
			const row = {
				runner: runner(),
				...source,
				build: "source",
				invocation: qualification ? `${invocation}/${index}` : undefined,
				scenario: "verifier",
				fixture,
				...observed,
				allocatedBytes: {
					fixture: (await stat(path)).blocks * 512,
					download: (await stat(downloaded)).blocks * 512,
				},
			};
			await report(`GALLERY-WIDE ${JSON.stringify(row)}`);
			checkWideClip(measurement, row);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}
	deepStrictEqual(maxima, new Set(["2206x946", "946x2206", "2176x960", "960x2176", "1440x1440"]));
}

if (import.meta.main) {
	const [mode, path, unit, profile, extra] = Bun.argv.slice(2);
	if (mode === undefined || (mode === "--qualification" && path === undefined)) {
		await measureWide(mode === "--qualification");
	} else if (
		mode === "--measure" &&
		path &&
		(unit === "1" || unit === "1024") &&
		profile &&
		extra === undefined
	) {
		const observed = await measureTransfer(path, Number(unit), verifierProfile(profile));
		console.log(JSON.stringify({ pid: process.pid, profile, ...observed }));
	} else throw new Error("Run measure-wide.ts [--qualification].");
}
