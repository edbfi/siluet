import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	appendChild,
	box,
	declareAvcSize,
	payload,
	replaceBox,
	rewrite,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { allMaxima, textFrameModels } from "../../../../../tests/fixtures/video/text-frame-cases";
import { writeTextFrameBounds } from "../../../../../tests/fixtures/video/text-frame-mp4";
import { textFrameProfiles } from "../../providers/poyo/text-frame-qualification";
import { downloadVideo } from "./download";
import { TruncatedVideoError, UnsupportedVideoError } from "./errors";
import { movieByteLimit, videoByteLimit } from "./limits";
import { verifyVideoFile } from "./verify-video";

test("the combined-maxima fixtures exercise exact and one-over D6 resource bounds", async () => {
	const directory = await mkdtemp(join(tmpdir(), "siluet-text-bounds-"));
	try {
		for (const model of textFrameModels) {
			const { allowance, shape } = allMaxima(model);
			const limit = textFrameProfiles[model].seconds;
			const exact = join(directory, "exact.mp4");
			const { videoSamples, audioSamples } = await writeTextFrameBounds(exact, shape);
			await expect(verifyVideoFile(exact, limit, allowance)).resolves.toEqual({
				width: shape.width,
				height: shape.height,
				duration: shape.seconds,
				tracks: [
					{ type: "video", samples: shape.seconds * 60 },
					{ type: "audio", samples: shape.seconds * 50 + 17 },
				],
			});
			await expect(verifyVideoFile(exact, limit)).rejects.toThrow("picture size");
			await rm(exact);
			const over = join(directory, "over.mp4");
			for (const [bounds, error] of [
				[{ bytes: videoByteLimit + 1 }, "file size"],
				[{ moovBytes: movieByteLimit + 1 }, "movie box over 4 MiB"],
				[{ videoSamples: videoSamples + 1 }, "sample count"],
				[{ audioSamples: audioSamples + 1 }, "sample count"],
			] as const) {
				await writeTextFrameBounds(over, shape, bounds);
				await expect(verifyVideoFile(over, limit, allowance)).rejects.toThrow(error);
				await rm(over);
			}
			const overTime = join(directory, "over-time.mp4");
			await writeTextFrameBounds(
				overTime,
				{ ...shape, fps: 24, seconds: shape.seconds + 1 },
				{ bytes: 512 * 1024 },
			);
			await expect(verifyVideoFile(overTime, limit, allowance)).rejects.toThrow(
				"presented duration",
			);
			await rm(overTime);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("qualified dimensions cannot bypass orientation, SPS, codec or colour checks", async () => {
	const allowance = "flux-3-text-1080p-16x9-v1";
	const port = "flux-3-text-1080p-9x16-v1";
	const directory = await mkdtemp(join(tmpdir(), "siluet-text-shape-"));
	try {
		const source = new URL(
			"../../../../../tests/fixtures/video/text-frames/1920x1088-24.mp4",
			import.meta.url,
		);
		const path = join(directory, "shape.mp4");
		const original = Buffer.from(await Bun.file(source).arrayBuffer());
		await expect(verifyVideoFile(source.pathname, 20, allowance)).resolves.toMatchObject({
			width: 1920,
			height: 1088,
		});
		await expect(verifyVideoFile(source.pathname, 20, port)).rejects.toThrow("picture size");
		await expect(verifyVideoFile(source.pathname, 20, "seedance-2-1080p-21x9-v1")).rejects.toThrow(
			"picture size",
		);
		const description = "moov/trak/mdia/minf/stbl/stsd/avc1";
		const hdr = box("colr", Buffer.from("6e636c7800090010000900", "hex"));
		for (const [bytes, reason, claim] of [
			[declareAvcSize(original, 1920, 1090), "picture size", allowance],
			[declareAvcSize(original, 1088, 1920), "SPS size differs from the track", port],
			[
				replaceBox(original, description, box("hvc1", payload(original, description))),
				"hvc1",
				allowance,
			],
			[appendChild(original, description, hdr), "transfer", allowance],
			[
				rewrite(original, `${description}/avcC`, (data) => {
					// High 10 profile_idc in both avcC and its first SPS.
					data[1] = 110;
					data[9] = 110;
					return data;
				}),
				"profile",
				allowance,
			],
			[Buffer.from("1a45dfa3874282847765626d", "hex"), "webm", allowance],
		] as const) {
			await writeFile(path, bytes);
			await expect(verifyVideoFile(path, 20, claim)).rejects.toThrow(reason);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("a declared one-over transfer is unsupported and a false length or truncated body can be retried", async () => {
	const directory = await mkdtemp(join(tmpdir(), "siluet-text-transfer-"));
	try {
		const source = { url: "https://images.example.org/g14c.mp4", fallback: null };
		const bytes = Bun.file(
			new URL("../../../../../tests/fixtures/video/text-frames/1920x1088-24.mp4", import.meta.url),
		);
		const transfer = (name: string, length: number, body: Blob) =>
			downloadVideo(source, join(directory, name), {
				resolve: async () => "93.184.216.34",
				request: async () =>
					new Response(body.stream(), { headers: { "content-length": String(length) } }),
			});
		await expect(transfer("over", videoByteLimit + 1, bytes)).rejects.toBeInstanceOf(
			UnsupportedVideoError,
		);
		await expect(transfer("false", bytes.size + 1, bytes)).rejects.toThrow("transfer was refused");
		await transfer("short", bytes.size - 1, bytes.slice(0, -1));
		await expect(
			verifyVideoFile(join(directory, "short"), 20, "flux-3-text-1080p-16x9-v1"),
		).rejects.toBeInstanceOf(TruncatedVideoError);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
