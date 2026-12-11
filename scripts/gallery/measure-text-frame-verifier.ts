import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type TextFrameAllowance,
	textFrameForAllowance,
	textFrameProfiles,
} from "../../src/lib/server/providers/poyo/text-frame-qualification";
import { downloadVideo } from "../../src/lib/server/services/video-media/download";
import { verifyVideoFile } from "../../src/lib/server/services/video-media/verify-video";
import {
	allMaxima,
	textFrameCases,
	textFrameModels,
} from "../../tests/fixtures/video/text-frame-cases";
import { writeTextFrameClip } from "../../tests/fixtures/video/text-frame-mp4";
import { deriveRows } from "../media-catalog/derive";
import { textFrameCandidate } from "../media-catalog/queue-build";
import { isolated } from "./measure-video-save";
import { reportTextFrame, rssUnit } from "./text-frame-measurement";

async function measure(path: string, unit: number, seconds: number, allowance: TextFrameAllowance) {
	const downloaded = `${path}.download`;
	const fixture = Bun.file(path);
	const peak = () => process.resourceUsage().maxRSS * unit;
	const before = peak();
	const started = performance.now();
	const transfer = await downloadVideo(
		{ url: "https://images.example.org/g14c.mp4", fallback: null },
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
	const video = await verifyVideoFile(downloaded, seconds, allowance);
	const verified = performance.now();
	return {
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

if (import.meta.main) {
	const [mode, path, unit, seconds, allowance] = Bun.argv.slice(2);
	if (mode === "--measure" && path && textFrameForAllowance(allowance)) {
		console.log(
			JSON.stringify(
				await measure(path, Number(unit), Number(seconds), allowance as TextFrameAllowance),
			),
		);
	} else if (mode === undefined) {
		const unit = await rssUnit();
		const rows = deriveRows();
		for (const model of textFrameModels) {
			const row = rows.find((row) => row.model === model);
			const candidate = row && textFrameCandidate(row);
			if (!candidate) throw new Error(`Missing exact qualification candidate for ${model}.`);
			for (const { shape, allowance, ratio } of [
				...textFrameCases.filter((entry) => entry.model === model),
				allMaxima(model),
			]) {
				if (!allowance) throw new Error("Missing fixture allowance.");
				const directory = await mkdtemp(join(tmpdir(), "siluet-text-verifier-"));
				try {
					const path = join(directory, "fixture.mp4");
					const fixture = await writeTextFrameClip(path, shape);
					const limit = textFrameProfiles[model].seconds;
					const observed: Awaited<ReturnType<typeof measure>> = JSON.parse(
						await isolated(
							import.meta.path,
							"--measure",
							path,
							String(unit),
							String(limit),
							allowance,
						),
					);
					const { video, transfer, maxRSS, stagesMs } = observed;
					if (
						video.width !== shape.width ||
						video.height !== shape.height ||
						video.duration !== shape.seconds ||
						video.tracks.length !== 2 ||
						video.tracks[0]?.type !== "video" ||
						video.tracks[0].samples !== fixture.videoSamples ||
						video.tracks[1]?.type !== "audio" ||
						video.tracks[1].samples !== fixture.audioSamples ||
						transfer.digest !== fixture.sha256
					)
						throw new Error("Qualification fixture metadata or transferred bytes differ.");
					await reportTextFrame(model, candidate.contract, "verifier", false, maxRSS.after, {
						ratio,
						fixture,
						video,
						maxRSS,
						stagesMs,
					});
				} finally {
					await rm(directory, { recursive: true, force: true });
				}
			}
		}
	} else throw new Error("Run measure-text-frame-verifier.ts with no arguments.");
}
