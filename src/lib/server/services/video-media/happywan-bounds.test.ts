import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { happyWanClips } from "../../../../../tests/fixtures/video/happywan";
import { locate, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { writeTextFrameClip } from "../../../../../tests/fixtures/video/text-frame-mp4";
import { verifyVideoFile } from "./verify-video";

test("HappyWan 45 s clips fit the ordinary 1080p profile at 24 fps and 64 MiB", async () => {
	const directory = await mkdtemp(join(tmpdir(), "happywan-frames-"));
	try {
		for (const [ratio, width, height] of [
			["16:9", 1920, 1080],
			["1:1", 1440, 1440],
			["9:16", 1080, 1920],
		] as const) {
			const path = join(directory, `${width}.mp4`);
			const fixture = await writeTextFrameClip(path, happyWanClips[ratio]);
			expect(fixture.bytes).toBe(64 * 1024 * 1024);
			await expect(verifyVideoFile(path, 45)).resolves.toEqual({
				width,
				height,
				duration: 45,
				tracks: [
					{ type: "video", samples: 1080 },
					{ type: "audio", samples: 2111 },
				],
			});
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("the 45 s profile inherits no exceptions for the three oversized 1080p frames", async () => {
	for (const frame of ["1664x1248", "1248x1664", "2206x946"]) {
		const path = join(
			import.meta.dir,
			"../../../../../tests/fixtures/video/text-frames",
			`${frame}-24.mp4`,
		);
		await expect(verifyVideoFile(path, 45)).rejects.toThrow("picture size");
	}
});

test("HappyWan accepts 46 seconds without audio and refuses one millisecond more", async () => {
	const directory = await mkdtemp(join(tmpdir(), "happywan-silent-"));
	try {
		const source = join(
			import.meta.dir,
			"../../../../../tests/fixtures/video/text-frames/1920x1080-24.mp4",
		);
		const second = Buffer.from(await Bun.file(source).arrayBuffer());
		const path = join(directory, "video.mp4");
		await Bun.write(path, retimeClip(second, 46));
		await expect(verifyVideoFile(path, 45)).resolves.toMatchObject({
			duration: 46,
			tracks: [{ type: "video", samples: 24 }],
		});
		await Bun.write(path, retimeClip(second, 46_001, 1_000));
		await expect(verifyVideoFile(path, 45)).rejects.toThrow("presented duration");
		await expect(verifyVideoFile(path, 46)).resolves.toMatchObject({ duration: 46.001 });
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("the HappyWan control reaches every D6 bound together and rejects each one over", async () => {
	const directory = await mkdtemp(join(tmpdir(), "happywan-control-"));
	const shape = happyWanClips.control;
	const mib = 1024 * 1024;
	try {
		for (const [overrides, audioSamples] of [
			[{}, 2317],
			[{ frameLength: 1024 }, 2174],
		] as const) {
			const path = join(directory, `${audioSamples}.mp4`);
			const fixture = await writeTextFrameClip(path, shape, overrides);
			expect(fixture.bytes).toBe(64 * mib);
			const headers = Buffer.from(await Bun.file(path).slice(0, 48).arrayBuffer());
			expect(locate(headers, "moov")[0].size).toBe(4 * mib);
			await expect(verifyVideoFile(path, 45)).resolves.toEqual({
				width: 1920,
				height: 1080,
				duration: 46,
				tracks: [
					{ type: "video", samples: 2760 },
					{ type: "audio", samples: audioSamples },
				],
			});
		}
		const over = join(directory, "over.mp4");
		for (const [bounds, detail] of [
			[{ bytes: 64 * mib + 1 }, "file size"],
			[{ moovBytes: 4 * mib + 1 }, "movie box over 4 MiB"],
			[{ videoSamples: 2761 }, "sample count"],
			[{ audioSamples: 2318 }, "sample count"],
			[{ frameLength: 1024, audioSamples: 2175 }, "sample count"],
		] as const) {
			await writeTextFrameClip(over, shape, { bytes: 5 * mib, ...bounds });
			await expect(verifyVideoFile(over, 45)).rejects.toThrow(detail);
			await rm(over);
		}
		// Hold both sample counts fixed. The AAC edit and movie grow by one 1 ms movie tick.
		await writeTextFrameClip(
			over,
			{ ...shape, seconds: 46.001 },
			{
				bytes: 5 * mib,
				videoSamples: 2760,
				audioSamples: 2317,
			},
		);
		await expect(verifyVideoFile(over, 45)).rejects.toThrow("presented duration");
		await expect(verifyVideoFile(over, 46)).resolves.toMatchObject({ duration: 46.001 });
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
