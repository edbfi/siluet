import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { happyWanClips } from "../../../../../tests/fixtures/video/happywan";
import { locate, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { seedanceProClips } from "../../../../../tests/fixtures/video/seedance-pro";
import { writeTextFrameBounds } from "../../../../../tests/fixtures/video/text-frame-mp4";
import { happyWanPreviewTrial, seedanceProPreviewTrial } from "./limits";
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
			await writeTextFrameBounds(path, happyWanClips[ratio]);
			expect(Bun.file(path).size).toBe(64 * 1024 * 1024);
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

test("wide HappyWan previews leave ordinary 45 s Save limits in place", async () => {
	const directory = await mkdtemp(join(tmpdir(), "happywan-preview-"));
	try {
		for (const [width, height] of [
			[1664, 1248],
			[1248, 1664],
			[2206, 946],
			[1920, 1088],
			[1088, 1920],
		]) {
			const path = join(directory, `${width}.mp4`);
			await writeTextFrameBounds(path, { width, height, seconds: 45, fps: 24 });
			await expect(verifyVideoFile(path, 45)).rejects.toThrow("picture size");
			await expect(verifyVideoFile(path, happyWanPreviewTrial)).resolves.toMatchObject({
				width,
				height,
				duration: 45,
			});
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test.each([
	{ name: "HappyWan", profile: happyWanPreviewTrial },
	{ name: "Seedance Pro", profile: seedanceProPreviewTrial },
])("$name previews require a frozen server profile and reject HEVC", async ({ profile }) => {
	for (const part of [profile, profile.bounds, profile.displayed, profile.coded])
		expect(Object.isFrozen(part)).toBe(true);
	const path = join(
		import.meta.dir,
		"../../../../../tests/fixtures/video/text-frames/2176x928-24.mp4",
	);
	await expect(verifyVideoFile(path, { ...profile })).rejects.toThrow("preview trial profile");
	const hevc = join(import.meta.dir, "../../../../../tests/fixtures/video/c2-main10-bt709.mp4");
	await expect(verifyVideoFile(hevc, profile)).rejects.toThrow("hvc1 is not allowed");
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
		await expect(verifyVideoFile(path, happyWanPreviewTrial)).resolves.toMatchObject({
			duration: 46,
		});
		await Bun.write(path, retimeClip(second, 46_001, 1_000));
		await expect(verifyVideoFile(path, 45)).rejects.toThrow("presented duration");
		await expect(verifyVideoFile(path, happyWanPreviewTrial)).rejects.toThrow("presented duration");
		await expect(verifyVideoFile(path, 46)).resolves.toMatchObject({ duration: 46.001 });
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

const happyWanSamples = { video: 2760, audio960: 2317, audio1024: 2174 };

test.each([
	{ name: "HappyWan control", shape: happyWanClips.control, profile: 45, ...happyWanSamples },
	{
		name: "HappyWan wide preview",
		shape: { ...happyWanClips.control, width: 2206, height: 946 },
		profile: happyWanPreviewTrial,
		...happyWanSamples,
	},
	{
		name: "Seedance 1.0 Pro text preview",
		shape: seedanceProClips.landscape,
		profile: seedanceProPreviewTrial,
		video: 660,
		audio960: 567,
		audio1024: 533,
	},
])("$name at and over each D6 limit", async ({ shape, profile, video, audio960, audio1024 }) => {
	const directory = await mkdtemp(join(tmpdir(), "wide-avc-"));
	const mib = 1024 * 1024;
	try {
		for (const [overrides, audioSamples] of [
			[{}, audio960],
			[{ frameLength: 1024 }, audio1024],
		] as const) {
			const path = join(directory, `${audioSamples}.mp4`);
			await writeTextFrameBounds(path, shape, overrides);
			expect(Bun.file(path).size).toBe(64 * mib);
			const headers = Buffer.from(await Bun.file(path).slice(0, 48).arrayBuffer());
			expect(locate(headers, "moov")[0].size).toBe(4 * mib);
			await expect(verifyVideoFile(path, profile)).resolves.toEqual({
				width: shape.width,
				height: shape.height,
				duration: shape.seconds,
				tracks: [
					{ type: "video", samples: video },
					{ type: "audio", samples: audioSamples },
				],
			});
		}
		const over = join(directory, "over.mp4");
		for (const [bounds, detail] of [
			[{ bytes: 64 * mib + 1 }, "file size"],
			[{ moovBytes: 4 * mib + 1 }, "movie box over 4 MiB"],
			[{ videoSamples: video + 1 }, "sample count"],
			[{ audioSamples: audio960 + 1 }, "sample count"],
			[{ frameLength: 1024, audioSamples: audio1024 + 1 }, "sample count"],
		] as const) {
			await writeTextFrameBounds(over, shape, { bytes: 5 * mib, ...bounds });
			await expect(verifyVideoFile(over, profile)).rejects.toThrow(detail);
			await rm(over);
		}
		// Hold both sample counts fixed. The AAC edit and movie grow by one 1 ms movie tick.
		await writeTextFrameBounds(
			over,
			{ ...shape, seconds: shape.seconds + 0.001 },
			{
				bytes: 5 * mib,
				videoSamples: video,
				audioSamples: audio960,
			},
		);
		await expect(verifyVideoFile(over, profile)).rejects.toThrow("presented duration");
		if (profile === 45)
			await expect(verifyVideoFile(over, 46)).resolves.toMatchObject({ duration: 46.001 });
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
