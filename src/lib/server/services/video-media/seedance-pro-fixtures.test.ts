import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locate } from "../../../../../tests/fixtures/video/mp4-boxes";
import { seedanceProClips } from "../../../../../tests/fixtures/video/seedance-pro";
import { writeTextFrameBounds } from "../../../../../tests/fixtures/video/text-frame-mp4";
import { seedanceProPreviewTrial } from "./limits";
import { verifyVideoFile } from "./verify-video";

test("the Pro trial reads all four BytePlus 1080p text examples at ten seconds", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pro-text-"));
	try {
		for (const [width, height] of [
			[1920, 1088],
			[1664, 1248],
			[1440, 1440],
			[2176, 928],
		]) {
			const path = join(directory, `${width}.mp4`);
			await writeTextFrameBounds(
				path,
				{ width, height, seconds: 10, fps: 24 },
				{ interleave: true },
			);
			await expect(verifyVideoFile(path, seedanceProPreviewTrial)).resolves.toEqual({
				width,
				height,
				duration: 10,
				tracks: [
					{ type: "video", samples: 240 },
					{ type: "audio", samples: 470 },
				],
			});
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test.each([
	["landscape", 2176, 960],
	["portrait", 960, 2176],
	["control", 1440, 1440],
] as const)(
	"Pro text %s reaches the combined file, header and sample limits",
	async (orientation, width, height) => {
		const directory = await mkdtemp(join(tmpdir(), "pro-max-"));
		try {
			const path = join(directory, "video.mp4");
			const shape = seedanceProClips[orientation];
			await writeTextFrameBounds(path, shape, { interleave: true });
			const file = Bun.file(path);
			expect(file.size).toBe(64 * 1024 * 1024);
			expect(locate(Buffer.from(await file.slice(0, 48).arrayBuffer()), "moov")[0].size).toBe(
				4 * 1024 * 1024,
			);
			const control = orientation === "control";
			if (!control) await expect(verifyVideoFile(path, 10)).rejects.toThrow("picture size");
			await expect(verifyVideoFile(path, control ? 10 : seedanceProPreviewTrial)).resolves.toEqual({
				width,
				height,
				duration: 11,
				tracks: [
					{ type: "video", samples: 660 },
					{ type: "audio", samples: 567 },
				],
			});
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	},
);
