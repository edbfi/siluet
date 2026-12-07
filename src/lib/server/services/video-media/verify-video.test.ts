import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdtemp, open, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterFileType,
	appendChild,
	box,
	type ContentCredentialsShape,
	c2paBox,
	declareAvcSize,
	h264Aac,
	locate,
	payload,
	replaceBox,
	retimeClip,
	rewrite,
	setAudioConfig,
	topLevelBox,
	undecodableH264Aac,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import {
	h3MaxShape,
	recordedClip,
	seedanceShape,
} from "../../../../../tests/fixtures/video/real-clips";
import { TruncatedVideoError, UnsupportedVideoError } from "./errors";
import { contentCredentialsByteLimit, movieByteLimit, videoByteLimit } from "./limits";
import { verifyVideoFile } from "./verify-video";

const directory = await mkdtemp(join(tmpdir(), "siluet-verify-video-"));
afterAll(() => rm(directory, { recursive: true, force: true }));
async function file(bytes: Buffer) {
	const path = join(directory, crypto.randomUUID());
	await writeFile(path, bytes);
	return path;
}
async function refusal(bytes: Buffer | string, seconds: number | null = null) {
	try {
		await verifyVideoFile(typeof bytes === "string" ? bytes : await file(bytes), seconds);
	} catch (error) {
		return error as Error;
	}
	throw new Error("Expected a refusal.");
}

test("the fixture verifies from its file", async () => {
	expect(await verifyVideoFile(await file(h264Aac()), null)).toMatchObject({
		width: 96,
		height: 64,
		duration: 2,
	});
});

test("a corrupt PPS behind a valid SPS passes the configuration checks", async () => {
	const bytes = undecodableH264Aac();
	const avcC = payload(bytes, "moov/trak/mdia/minf/stbl/stsd/avc1/avcC");
	expect(avcC.includes(Buffer.from([0x68, 0x82, 0x08]))).toBe(true);
	expect(await verifyVideoFile(await file(bytes), null)).toMatchObject({ width: 96, height: 64 });
});

test("an EBML file gets the WebM reason", async () => {
	const webm = Buffer.from("1a45dfa39f4286810142f7810142f2810442f381084282847765626d", "hex");
	const error = await refusal(Buffer.concat([webm, Buffer.alloc(64)]));
	expect(error).toBeInstanceOf(UnsupportedVideoError);
	expect((error as UnsupportedVideoError).reason).toBe("webm");
});

test("a file that ends inside a box is truncated, not unsupported", async () => {
	const source = h264Aac();
	const moov = locate(source, "moov")[0];
	for (const end of [source.length - 100, moov.start + 100, source.length + 2]) {
		const bytes =
			end > source.length ? Buffer.concat([source, Buffer.alloc(2)]) : source.subarray(0, end);
		expect(await refusal(bytes)).toBeInstanceOf(TruncatedVideoError);
	}
});

test("trailing boxes, fragments, oversized movies and oversized files are refused", async () => {
	const source = h264Aac();
	for (const [bytes, reason] of [
		[Buffer.concat([source, box("junk")]), /junk at the top level/],
		[Buffer.concat([source, box("moof")]), /fragmented MP4/],
		[
			appendChild(source, "moov", box("free", Buffer.alloc(movieByteLimit))),
			/movie box over 4 MiB/,
		],
	] as const) {
		const error = await refusal(bytes);
		expect(error).toBeInstanceOf(UnsupportedVideoError);
		expect(error.message).toMatch(reason);
	}
	const large = await file(source);
	await truncate(large, 64 * 1024 * 1024 + 1);
	expect((await refusal(large)).message).toMatch(/file size/);
});

/** Grow `source`'s mdat by 60 MiB of holes and record every read verification makes. */
async function readsOfGrown(source: Buffer) {
	const mdat = locate(source, "mdat")[0];
	const extra = 60 * 1024 * 1024;
	const grown = Buffer.from(source);
	grown.writeUInt32BE(mdat.size + extra, mdat.start);
	const path = await file(grown);
	await truncate(path, grown.length + extra);
	const probe = await open(path);
	const proto = Object.getPrototypeOf(probe);
	await probe.close();
	const reads: number[] = [];
	const original = proto.read;
	const spy = spyOn(proto, "read").mockImplementation(function (this: unknown, ...args: unknown[]) {
		if (typeof args[2] === "number") reads.push(args[2]);
		return original.apply(this, args);
	});
	try {
		expect(await verifyVideoFile(path, null)).toMatchObject({ duration: 2 });
	} finally {
		spy.mockRestore();
	}
	return reads;
}

test("a 60 MiB mdat is checked from headers with at most 4 MiB buffered", async () => {
	const reads = await readsOfGrown(h264Aac());
	expect(Math.max(...reads)).toBeLessThanOrEqual(movieByteLimit);
	expect(reads.reduce((a, b) => a + b, 0)).toBeLessThan(64 * 1024);
});

test("a complete non-MP4 file is unsupported, not truncated", async () => {
	const png = Buffer.concat([
		Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
		Buffer.alloc(64),
	]);
	const html = Buffer.from("<!DOCTYPE html><html><body>Not found</body></html>\n");
	for (const bytes of [png, html])
		expect(await refusal(bytes)).toBeInstanceOf(UnsupportedVideoError);
});

test("a file cut at a box boundary before moov or mdat is truncated", async () => {
	const source = h264Aac();
	const [ftyp] = locate(source, "ftyp");
	const [moov] = locate(source, "moov");
	const [mdat] = locate(source, "mdat");
	const span = (node: { start: number; size: number }) =>
		source.subarray(node.start, node.start + node.size);
	const faststartCut = source.subarray(0, moov.start + moov.size);
	const moovLastCut = Buffer.concat([span(ftyp), span(mdat)]);
	for (const bytes of [faststartCut, moovLastCut])
		expect(await refusal(bytes)).toBeInstanceOf(TruncatedVideoError);
	const noFileType = source.subarray(ftyp.size);
	expect(await refusal(noFileType)).toBeInstanceOf(UnsupportedVideoError);
});

test("an H3 Max-shaped clip with a C2PA box verifies", async () => {
	expect(await verifyVideoFile(await file(h3MaxShape()), null)).toMatchObject({
		width: 96,
		height: 64,
		duration: 2,
	});
});

test("a Seedance-shaped clip verifies", async () => {
	const bytes = seedanceShape();
	expect(
		["ftyp", "uuid", "free", "mdat", "moov"].map((type) => locate(bytes, type)[0].start),
	).toEqual([
		0,
		32,
		32 + 21_456,
		32 + 21_456 + 8,
		bytes.length - topLevelBox(bytes, "moov").length,
	]);
	expect(await verifyVideoFile(await file(bytes), null)).toEqual(
		await verifyVideoFile(await file(h264Aac()), null),
	);
});

test("the priming exception holds only for plain AAC-LC, without active SBR", async () => {
	// AAC-LC 48 kHz mono, then nothing, an SBR-absent or an SBR-present sync extension.
	const [none, absent, present] = ["1188", "118856e500", "118856e598"].map((hex) =>
		Buffer.from(hex, "hex"),
	);
	for (const config of [none, absent])
		expect(
			await verifyVideoFile(await file(setAudioConfig(seedanceShape(), config)), null),
		).toMatchObject({ duration: 2 });
	const error = await refusal(setAudioConfig(seedanceShape(), present));
	expect(error).toBeInstanceOf(UnsupportedVideoError);
	expect(error.message).toMatch(/stts duration differs from mdhd/);
	// Without priming, D6 accepts the same configuration as before.
	expect(await verifyVideoFile(await file(setAudioConfig(h264Aac(), present)), null)).toMatchObject(
		{ duration: 2 },
	);
});

test("C2PA boxes with 64-bit headers and one of exactly 1 MiB verify", async () => {
	for (const credentials of [
		c2paBox(4096, { wideBox: true }),
		c2paBox(4096, { wideStore: true }),
		c2paBox(contentCredentialsByteLimit),
	])
		expect(
			await verifyVideoFile(await file(afterFileType(h264Aac(), credentials)), null),
		).toMatchObject({
			duration: 2,
		});
});

test("every other uuid and every misframed or misplaced C2PA box is refused", async () => {
	const source = h264Aac();
	const shaped = (shape: ContentCredentialsShape) => afterFileType(source, c2paBox(4096, shape));
	const xmp = "be7acfcb97a942e89c71999491e3afac";
	// ftyp, moov, C2PA, free, mdat: the box arrives too late for chunk offsets to move.
	const movieEnd = 32 + topLevelBox(source, "moov").length;
	const afterMovie = Buffer.concat([
		source.subarray(0, movieEnd),
		c2paBox(4096),
		source.subarray(movieEnd),
	]);
	const cases: [string, Buffer, RegExp][] = [
		["XMP", shaped({ extendedType: xmp }), /uuid at the top level/],
		["merkle", shaped({ purpose: "merkle" }), /content credentials purpose/],
		["update", shaped({ purpose: "update" }), /content credentials purpose/],
		["original", shaped({ purpose: "original" }), /content credentials purpose/],
		["version 1", shaped({ versionFlags: 0x0100_0000 }), /content credentials version/],
		["flags 1", shaped({ versionFlags: 1 }), /content credentials version/],
		["Merkle offset", shaped({ merkleOffset: 1n }), /content credentials Merkle offset/],
		["non-jumb", shaped({ storeBox: "free" }), /content credentials store\./],
		[
			"store type",
			shaped({ storeType: "6332706100110010800000aa00389b72" }),
			/content credentials description/,
		],
		["label", shaped({ label: "c2pb" }), /content credentials description/],
		["toggles", shaped({ toggles: 7 }), /content credentials description/],
		["jumb size 0", shaped({ storeSize: 0 }), /content credentials store size/],
		["40 bytes", afterFileType(source, c2paBox(40)), /box is too short/],
		["82 bytes", afterFileType(source, c2paBox(82)), /content credentials store size/],
		["trailing", shaped({ storeSize: 4096 - 45 - 8 }), /store must fill its box/],
		["overrun", shaped({ storeSize: 4096 - 45 + 8 }), /store must fill its box/],
		[
			"1 MiB + 1",
			afterFileType(source, c2paBox(contentCredentialsByteLimit + 1)),
			/content credentials over 1 MiB/,
		],
		[
			"second box",
			afterFileType(source, c2paBox(4096), c2paBox(4096)),
			/one content credentials box/,
		],
		["after moov", afterMovie, /content credentials position/],
		["after mdat", Buffer.concat([source, c2paBox(4096)]), /content credentials position/],
		["before ftyp", Buffer.concat([c2paBox(4096), source]), /content credentials position/],
	];
	for (const [label, bytes, reason] of cases) {
		const error = await refusal(bytes);
		expect(error, label).toBeInstanceOf(UnsupportedVideoError);
		expect(error.message, label).toMatch(reason);
	}
});

test("a file that ends inside the C2PA box is truncated", async () => {
	expect(await refusal(h3MaxShape().subarray(0, 32 + 5000))).toBeInstanceOf(TruncatedVideoError);
	// The extended type is cut short, so the box could still be C2PA.
	expect(await refusal(h3MaxShape().subarray(0, 32 + 20))).toBeInstanceOf(TruncatedVideoError);
});

test("another uuid that overruns the file is unsupported, not truncated", async () => {
	const xmp = "be7acfcb97a942e89c71999491e3afac";
	for (const wideBox of [false, true]) {
		const bytes = afterFileType(h264Aac(), c2paBox(4096, { extendedType: xmp, wideBox }));
		const error = await refusal(bytes.subarray(0, 32 + 100));
		expect(error).toBeInstanceOf(UnsupportedVideoError);
		expect(error.message).toMatch(/uuid at the top level/);
	}
});

test("a 1 MiB C2PA box and a 60 MiB mdat verify with under 64 KiB read", async () => {
	const reads = await readsOfGrown(afterFileType(h264Aac(), c2paBox(contentCredentialsByteLimit)));
	expect(Math.max(...reads)).toBeLessThanOrEqual(movieByteLimit);
	expect(reads.reduce((a, b) => a + b, 0)).toBeLessThan(64 * 1024);
});

test.each([15, 30, null])(
	"the recorded H3 Max and Seedance structures verify under a %p-second limit",
	async (seconds) => {
		expect(await verifyVideoFile(await file(recordedClip("h3-max")), seconds)).toEqual({
			width: 832,
			height: 480,
			duration: 5.166666666666667,
			tracks: [
				{ type: "video", samples: 124 },
				{ type: "audio", samples: 162 },
			],
		});
		expect(await verifyVideoFile(await file(recordedClip("seedance")), seconds)).toEqual({
			width: 854,
			height: 480,
			duration: 4.064,
			tracks: [
				{ type: "video", samples: 97 },
				{ type: "audio", samples: 128 },
			],
		});
	},
);

test("a bad Save limit is a programming error raised before the file opens", async () => {
	const missing = join(directory, "missing.mp4");
	for (const seconds of [0, -1, 15.5, 61, Number.NaN, undefined])
		await expect(verifyVideoFile(missing, seconds as number)).rejects.toThrow(TypeError);
	await expect(verifyVideoFile(missing, 30)).rejects.toThrow(/ENOENT/);
});

test("a clip at its limit plus one second verifies from its file", async () => {
	const edge = await file(retimeClip(h3MaxShape(), 31, 2));
	expect(await verifyVideoFile(edge, 30)).toMatchObject({ duration: 31 });
	expect(await refusal(await file(retimeClip(h3MaxShape(), 311, 20)), 30)).toBeInstanceOf(
		UnsupportedVideoError,
	);
});

test("the documented H3 Max widescreen picture requires its allowance", async () => {
	const path = "tests/fixtures/video/h3-max-widescreen.mp4";
	expect((await refusal(path, 15)).message).toContain("picture size");
	expect(await verifyVideoFile(path, 15, "h3-max-1080p-21x9-v1")).toMatchObject({
		width: 2200,
		height: 942,
	});
});

test("the widescreen allowance keeps the exact dimensions and matching SPS", async () => {
	const source = await readFile("tests/fixtures/video/h3-max-widescreen.mp4");
	const allowance = "h3-max-1080p-21x9-v1";
	for (const [width, height] of [
		[2196, 942],
		[942, 2200],
	]) {
		const path = await file(declareAvcSize(source, width, height));
		await expect(verifyVideoFile(path, 15, allowance)).rejects.toThrow("picture size");
	}
	const wrongSps = await file(declareAvcSize(h264Aac(), 2200, 942));
	await expect(verifyVideoFile(wrongSps, 15, allowance)).rejects.toThrow(
		"SPS size differs from the track",
	);
	// AVC configuration from a synthetic 1920 × 1080 color clip, attached to the existing
	// fixture's sample tables. The verifier qualifies the declared frame and SPS together.
	const config = Buffer.from(
		"01640028ffe1001b67640028acd940780227e5c044000003000400000300c03c60c65801000668ebe3cb22c0fdf8f800",
		"hex",
	);
	const ordinary = await file(
		rewrite(
			declareAvcSize(h264Aac(), 1920, 1080),
			"moov/trak/mdia/minf/stbl/stsd/avc1/avcC",
			() => config,
		),
	);
	const expected = await verifyVideoFile(ordinary, 15);
	expect(expected).toMatchObject({ width: 1920, height: 1080 });
	expect(await verifyVideoFile(ordinary, 15, allowance)).toEqual(expected);
});

test("the two Seedance 2 allowances admit only their exact orientation beyond the ordinary area limit", async () => {
	for (const [ratio, other, width, height] of [
		["4x3", "3x4", 1664, 1248],
		["3x4", "4x3", 1248, 1664],
	] as const) {
		const source = new URL(
			`../../../../../tests/fixtures/video/seedance-2-${ratio}.mp4`,
			import.meta.url,
		);
		const path = source.pathname;
		const allowance = `seedance-2-1080p-${ratio}-v1` as const;
		await expect(verifyVideoFile(path, 15, allowance)).resolves.toMatchObject({
			width,
			height,
			duration: 15,
		});
		await expect(verifyVideoFile(path, 15)).rejects.toThrow("picture size");
		await expect(verifyVideoFile(path, 15, `seedance-2-1080p-${other}-v1`)).rejects.toThrow(
			"picture size",
		);
		await expect(verifyVideoFile(path, 15, "h3-max-1080p-21x9-v1")).rejects.toThrow("picture size");
		const valid = await readFile(source);
		const adjacent = await file(declareAvcSize(valid, width + 2, height));
		await expect(verifyVideoFile(adjacent, 15, allowance)).rejects.toThrow("picture size");
		const wrongSps = await file(declareAvcSize(h264Aac(), width, height));
		await expect(verifyVideoFile(wrongSps, 15, allowance)).rejects.toThrow(
			"SPS size differs from the track",
		);
		const ordinary = await file(h264Aac());
		expect(await verifyVideoFile(ordinary, 15, allowance)).toEqual(
			await verifyVideoFile(ordinary, 15),
		);
		await expect(verifyVideoFile(path, 13, allowance)).rejects.toThrow();

		const sampleDescription = "moov/trak/mdia/minf/stbl/stsd/avc1";
		const unsupportedCodec = replaceBox(
			valid,
			sampleDescription,
			box("hvc1", payload(valid, sampleDescription)),
		);
		await expect(verifyVideoFile(await file(unsupportedCodec), 15, allowance)).rejects.toThrow(
			"hvc1",
		);
		const hdr = box("colr", Buffer.from("6e636c7800090010000900", "hex"));
		await expect(
			verifyVideoFile(await file(appendChild(valid, sampleDescription, hdr)), 15, allowance),
		).rejects.toThrow("transfer");

		const tooManySamples = rewrite(valid, "moov/trak/mdia/minf/stbl/stsz", (sizes) => {
			sizes.writeUInt32BE(16 * 60 + 1, 8);
			return sizes;
		});
		await expect(verifyVideoFile(await file(tooManySamples), 15, allowance)).rejects.toThrow(
			"sample count",
		);
		const tooLarge = await file(valid);
		await truncate(tooLarge, videoByteLimit + 1);
		await expect(verifyVideoFile(tooLarge, 15, allowance)).rejects.toThrow("file size");
	}
});
