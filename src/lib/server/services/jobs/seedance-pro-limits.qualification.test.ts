import { expect, test } from "bun:test";
import { join } from "node:path";
import { declareAvcSize, rewrite } from "../../../../../tests/fixtures/video/mp4-boxes";
import { seedanceProClips } from "../../../../../tests/fixtures/video/seedance-pro";
import type { BoundOverride, ClipShape } from "../../../../../tests/fixtures/video/text-frame-mp4";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import {
	classified,
	otherVideoLimits,
	refused,
	tenSeconds,
	verified,
	writeClip,
} from "../gallery/video-limits.fixture";
import { happyWanPreviewTrial } from "../video-media/limits";
import { verifyVideoFile } from "../video-media/verify-video";
import { acceptedTrial, due, openDelivery, stampedSuite } from "./seedance-pro.fixture";

const mib = 1024 * 1024;

/** A completed trial. Its Save is held, so no worker can claim it. */
async function completedTrial(f: DeliveryFixture) {
	const { id, read } = await acceptedTrial(f);
	expect(await read()).toBe(true);
	return id;
}

const { landscape, portrait } = seedanceProClips;

stampedSuite("Seedance Pro captured file limits", () => {
	test.each([
		tenSeconds(1920, 1088),
		tenSeconds(1664, 1248),
		tenSeconds(1440, 1440),
		tenSeconds(2176, 928),
		landscape,
		portrait,
	])("a captured $width × $height file of $seconds seconds is saved", async (shape) => {
		await using f = await openDelivery();
		const id = await completedTrial(f);
		const path = await writeClip(f, shape, { interleave: true });
		const { original, saved } = await classified(f, id, path, due);
		expect(original).toMatchObject({ ...verified, size: Bun.file(path).size });
		const { width, height, seconds: duration } = shape;
		expect(saved).toMatchObject({ width, height, duration });
	});

	const small = { bytes: 5 * mib };
	const widestFrame = () =>
		Bun.file(
			new URL("../../../../../tests/fixtures/video/text-frames/2176x928-24.mp4", import.meta.url),
		);
	const declared = (width: number, height: number) => async (f: DeliveryFixture) => {
		const path = join(f.db.directory, "fixture.mp4");
		await Bun.write(
			path,
			declareAvcSize(Buffer.from(await widestFrame().arrayBuffer()), width, height),
		);
		return path;
	};
	const bounded =
		(overrides: BoundOverride, shape: ClipShape = landscape) =>
		(f: DeliveryFixture) =>
			writeClip(f, shape, { ...small, ...overrides });
	// HappyWan accepts the files marked true, so only the Pro limits can refuse them.
	test.each([
		["a HappyWan frame", "dimensions", true, bounded({}, tenSeconds(2206, 946))],
		[
			"a HappyWan length",
			"duration",
			true,
			bounded({}, { ...tenSeconds(1440, 1440), seconds: 12 }),
		],
		["2,177 pixels on one edge", "dimensions", false, declared(2177, 928)],
		["8 pixels over the area", "dimensions", false, declared(2044, 1022)],
		["one coded column over", "profile", true, paddedFrame],
		[
			"one millisecond over",
			"duration",
			true,
			bounded({ videoSamples: 660, audioSamples: 567 }, { ...landscape, seconds: 11.001 }),
		],
		["one video sample over", "profile", false, bounded({ videoSamples: 661 })],
		["one audio sample over", "profile", true, bounded({ audioSamples: 568 })],
		["one byte over 64 MiB", "size", false, bounded({ bytes: 64 * mib + 1 })],
		["one byte over a 4 MiB header", "profile", false, bounded({ moovBytes: 4 * mib + 1 })],
	] as const)("%s is kept without a preview", async (_name, reason, happyWan, write) => {
		await using f = await openDelivery();
		const id = await completedTrial(f);
		const path = await write(f);
		if (happyWan) await verifyVideoFile(path, happyWanPreviewTrial);
		const { original, saved } = await classified(f, id, path, due);
		expect(original).toMatchObject({ ...refused(reason), size: Bun.file(path).size });
		expect(saved).toBeNull();
	});

	/** The crop hides 16 coded pixels, so the displayed 2,176 × 928 frame still fits. */
	async function paddedFrame(f: DeliveryFixture) {
		const path = join(f.db.directory, "fixture.mp4");
		const source = Buffer.from(await widestFrame().arrayBuffer());
		const config = Buffer.from("01640028ffe1000c67640028acb401120ebc4e8001000668ebe3cb22c0", "hex");
		await Bun.write(
			path,
			rewrite(source, "moov/trak/mdia/minf/stbl/stsd/avc1/avcC", () => config),
		);
		return path;
	}

	otherVideoLimits();
});
