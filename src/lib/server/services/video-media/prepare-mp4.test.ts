import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, truncate, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	avc1,
	clipWithSamples,
	fixtureLayout,
	fixtureSamples,
	m1Clip,
	m1ClipPath,
	m1MainCabacPath,
	m1MainCavlcPath,
	m1MbaffPath,
	m1MultislicePath,
	mdia,
	nal,
	sampleNals,
	stbl,
	trak,
	words,
} from "../../../../../tests/fixtures/video/m1-mp4";
import { budgetAnchorPath } from "../../../../../tests/fixtures/video/m1-mp4-bounds";
import { m2Clip } from "../../../../../tests/fixtures/video/m2-mp4";
import {
	afterFileType,
	appendChild,
	box,
	c2paBox,
	h264Aac,
	moveMovieAfterMedia,
	payload,
	replaceBox,
	retimeClip,
	rewrite,
	setField,
	topLevelBox,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { exifTool } from "../media-cleanup/metadata-inspection.fixture";
import { checkAvcConfig } from "./avc";
import { scanAvcSample } from "./avc-samples";
import { TruncatedVideoError, UnsupportedVideoError } from "./errors";
import { inputPictureFits, mp4AttachedByteLimit, mp4SentByteLimit } from "./limits";
import * as positionalIo from "./positional-io";
import { prepareMp4 } from "./prepare-mp4";
import { verifyVideoFile } from "./verify-video";

const original = { kind: "mp4-input", layout: "original" } as const;
const cleaned = { kind: "mp4-input", layout: "cleaned" } as const;
const edit = `${trak}/edts/elst`;
const avcC = `${avc1}/avcC`;
const userSei = (byte = 0x41) => Buffer.from([6, 5, 16, ...Array<number>(16).fill(byte), 0x80]);
const u16 = (value: number) => Buffer.of(value >>> 8, value & 0xff);
const itemLocation = (dataReference: number) =>
	box("iloc", words(0x02000000), u16(0), words(1, 1), u16(0), u16(dataReference), u16(0));
const itemInfo = (protectionIndex: number) =>
	box(
		"iinf",
		words(0),
		u16(1),
		box(
			"infe",
			words(0x02000000),
			u16(1),
			u16(protectionIndex),
			Buffer.from("mimeitem\0text/plain\0\0"),
		),
	);
let scratch: string;
let source: string;
let cleanedPath: string;

beforeEach(async () => {
	scratch = await mkdtemp(join(tmpdir(), "siluet-mp4-"));
	source = join(scratch, "source.mp4");
	cleanedPath = join(scratch, "prepared.mp4");
});

afterEach(async () => {
	await rm(scratch, { recursive: true, force: true });
});

async function refuse(bytes: Buffer, detail: string | typeof TruncatedVideoError) {
	await Bun.write(source, bytes);
	await expect(prepareMp4(source)).rejects.toThrow(detail);
	await expect(prepareMp4(source, { cleanedPath })).rejects.toThrow(detail);
	await expect(stat(cleanedPath)).rejects.toThrow("ENOENT");
}

function nalType(sample: Buffer) {
	return sample[4] & 31;
}

function firstSample(change: (sample: Buffer) => Buffer) {
	const samples = fixtureSamples();
	samples[0] = change(samples[0]);
	return clipWithSamples(samples);
}

test("remuxes the decodable four-second 854×480 clip and keeps Save compatible", async () => {
	const expected = {
		width: 854,
		height: 480,
		duration: 4,
		tracks: [{ type: "video" as const, samples: 96 }],
	};
	expect(await prepareMp4(m1ClipPath, { cleanedPath })).toMatchObject(expected);
	expect(await verifyVideoFile(cleanedPath, 15)).toEqual(expected);
	expect(await verifyVideoFile(cleanedPath, cleaned)).toEqual(expected);
	expect((await stat(cleanedPath)).mode & 0o777).toBe(0o600);
	const samples = fixtureSamples();
	expect(nalType(samples[0])).toBe(6);
	expect(samples[0].includes("x264")).toBe(true);
	samples[0] = samples[0].subarray(4 + samples[0].readUInt32BE());
	expect(payload(await readFile(cleanedPath), "mdat")).toEqual(Buffer.concat(samples));
});

const isUserSei = (unit: Buffer) => nalType(unit) === 6 && unit[5] === 5;

test("Mini remux preserves a trimmed video timeline and reports the same exact count on readback", async () => {
	let clip = setField(m2Clip(), "moov/mvhd", 16, 96_000);
	clip = setField(clip, edit, 8, 96_000);
	clip = setField(clip, `${trak}/tkhd`, 20, 96_000);
	// 96 samples totalling 49,152 ticks at 12,289 Hz. Only two seconds are presented.
	clip = setField(clip, `${mdia}/mdhd`, 12, 12_289);
	await Bun.write(source, clip);
	await expect(prepareMp4(source, { audio: true })).rejects.toThrow("movie duration");
	const mini = { audio: true, mini: true } as const;
	const expected = { duration: 2, miniDuration: { numerator: "49152", denominator: "12289" } };
	expect(await prepareMp4(source, mini)).toMatchObject(expected);
	expect(await prepareMp4(source, { ...mini, cleanedPath })).toMatchObject(expected);
	expect(await verifyVideoFile(cleanedPath, { ...cleaned, ...mini })).toMatchObject(expected);
	await expect(verifyVideoFile(cleanedPath, { ...cleaned, audio: true })).rejects.toThrow(
		"movie duration",
	);
	expect(await verifyVideoFile(cleanedPath, 15)).not.toHaveProperty("miniDuration");
});

test("keeps single-picture MBAFF samples in both preparation modes", async () => {
	const bytes = await readFile(m1MbaffPath);
	const samples = fixtureSamples(bytes);
	const config = checkAvcConfig(payload(bytes, avcC), 854, 480, true);
	expect(scanAvcSample(samples[0], config).primary).toMatchObject({
		field: 0,
		picture: { sequence: { frames: 0, mbaff: true } },
	});
	expect(await prepareMp4(m1MbaffPath)).toMatchObject({ bytes: bytes.length });
	await prepareMp4(m1MbaffPath, { cleanedPath });
	const output = await readFile(cleanedPath);
	expect(payload(output, avcC)).toEqual(payload(bytes, avcC));
	expect(payload(output, "mdat")).toEqual(
		Buffer.concat(samples.flatMap(sampleNals).filter((unit) => !isUserSei(unit))),
	);
});

test("refuses separate top and bottom field pictures packed into one sample", async () => {
	const bytes = await readFile(m1MbaffPath);
	const avc = checkAvcConfig(payload(bytes, avcC), 854, 480, true);
	// Synthetic non-IDR slice headers for this SPS/PPS. The fields differ only in
	// bottom_field_flag. The opaque CABAC bytes serve the bounded slice scan.
	const fields = [
		nal(Buffer.from("41888c203bff4080", "hex")),
		nal(Buffer.from("41888e203bff4080", "hex")),
	];
	for (const [bottom, unit] of fields.entries()) {
		const timing = nal(Buffer.of(6, 1, 1, ((bottom + 1) << 4) | 4, 0x80));
		expect(scanAvcSample(Buffer.concat([timing, unit]), avc).primary).toMatchObject({
			field: 1,
			bottom,
		});
	}
	const samples = fixtureSamples(bytes);
	samples[1] = Buffer.concat(fields);
	await refuse(
		clipWithSamples(samples, { source: bytes }),
		"sample contains more than one coded picture",
	);
});

test("keeps all three coded slices and timing SEI in each sample of a decodable multislice clip", async () => {
	const bytes = await readFile(m1MultislicePath);
	const retained = fixtureSamples(bytes).flatMap((sample) => {
		const units = sampleNals(sample);
		const types = units.map(nalType);
		expect(types.slice(-3)).toEqual(Array<number>(3).fill(types[types.length - 1]));
		expect([1, 5]).toContain(types[types.length - 1]);
		expect(types.slice(0, -3).every((type) => type === 6)).toBe(true);
		return units.filter((unit) => !isUserSei(unit));
	});
	await Bun.write(source, bytes);
	expect(await prepareMp4(source)).toMatchObject({ bytes: bytes.length });
	expect(await readFile(source)).toEqual(bytes);
	await prepareMp4(source, { cleanedPath });
	expect(await verifyVideoFile(cleanedPath, 15)).toMatchObject({ duration: 4 });
	expect(payload(await readFile(cleanedPath), "mdat")).toEqual(Buffer.concat(retained));
});

test("refuses a slice truncated after its frame number or after CABAC alignment", async () => {
	// In this FFmpeg-generated IDR, frame_num ends in byte three, and CABAC
	// alignment ends in byte five. A stop bit alone cannot supply slice data.
	const truncated = (size: number, trailing: Buffer) =>
		firstSample((sample) => {
			const [, coded] = sampleNals(sample);
			return nal(Buffer.concat([coded.subarray(4, 4 + size), trailing]));
		});
	await refuse(truncated(3, Buffer.alloc(0)), "slice header ends early");
	await refuse(truncated(5, Buffer.of(0x80)), "coded slice lacks slice data");
});

test("refuses two ordinary coded pictures in one sample", () =>
	refuse(
		firstSample((sample) => Buffer.concat([sample, fixtureSamples()[1]])),
		"sample contains more than one coded picture",
	));

test("distinguishes slice picture order when frame number and reference status agree", async () => {
	const bytes = await readFile(m1MultislicePath);
	const samples = fixtureSamples(bytes);
	// FFmpeg trace_headers reports frame_num 9 and nal_ref_idc 0 for both
	// pictures, with pic_order_cnt_lsb 10 and 14. The slice addresses still increase.
	const [timing, firstSlice] = sampleNals(samples[39]);
	const [, , secondSlice, thirdSlice] = sampleNals(samples[40]);
	samples[39] = Buffer.concat([timing, firstSlice, secondSlice, thirdSlice]);
	await refuse(
		clipWithSamples(samples, { source: bytes }),
		"sample contains more than one coded picture",
	);
});

test("requires a distinct primary picture across adjacent samples and chunks", async () => {
	const samples = fixtureSamples();
	// clipWithSamples starts its second chunk at sample index 2.
	samples[2] = samples[1];
	await refuse(clipWithSamples(samples), "adjacent samples repeat a primary coded picture");
});

test.each([
	[0, 47, "IDR long-term reference flag"],
	[5, 93, "non-IDR reference picture number"],
] as const)("refuses differing reference marking in sample %i, bit %i (%s)", async (index, bit) => {
	const bytes = await readFile(m1MultislicePath);
	const samples = fixtureSamples(bytes);
	const units = sampleNals(samples[index]);
	// FFmpeg trace_headers locates the flag/operand relative to the second slice's NAL header.
	const slice = units.at(-2);
	if (!slice) throw new Error("The fixture lacks its second slice.");
	slice[4 + (bit >> 3)] ^= 1 << (7 - (bit & 7));
	await refuse(
		clipWithSamples(samples, { source: bytes }),
		"reference picture marking differs within picture",
	);
});

test("refuses SEI, including removable user data, after the picture", async () => {
	for (const sei of [userSei(), Buffer.of(6, 1, 0, 0x80)])
		await refuse(
			firstSample((sample) => Buffer.concat([sample, nal(sei)])),
			"SEI after coded slices",
		);
});

test("refuses a buffering period after another SEI payload", async () => {
	const earlyTiming = Buffer.of(6, 1, 0, 0x80);
	const lateBuffering = Buffer.of(6, 0, 1, 0xc0, 0x80);
	const sameNal = nal(Buffer.concat([earlyTiming.subarray(0, -1), lateBuffering.subarray(1)]));
	const nextNal = Buffer.concat([nal(userSei()), nal(lateBuffering)]);
	for (const sei of [sameNal, nextNal])
		await refuse(
			firstSample((sample) => Buffer.concat([sei, sample])),
			"SEI buffering period order",
		);
});

test("checks the advertised avcC level against the SPS level", async () => {
	const withLevel = (level: number) =>
		rewrite(m1Clip(), avcC, (config) => {
			const bytes = Buffer.from(config);
			bytes[3] = level;
			return bytes;
		});
	await refuse(withLevel(10), "avcC level is lower than an SPS level");
	await refuse(withLevel(255), "avcC level indication");
	const bytes = withLevel(31);
	await Bun.write(source, bytes);
	await prepareMp4(source, { cleanedPath });
	expect(payload(await readFile(cleanedPath), avcC)).toEqual(payload(bytes, avcC));
});

test("refuses an avcC compatibility flag absent from the source SPS", async () => {
	const bytes = rewrite(m1Clip(), avcC, (config) => {
		const changed = Buffer.from(config);
		changed[2] |= 0x40;
		return changed;
	});
	await refuse(bytes, "avcC compatibility flags differ from an SPS");
});

test("refuses High with B slices advertised as Baseline and keeps D6 Save admission", async () => {
	const bytes = rewrite(m1Clip(), avcC, (config) => {
		// Drop the High-only extension so the profile declaration is the only refusal.
		const changed = Buffer.from(config.subarray(0, -4));
		changed[1] = 66;
		return changed;
	});
	await refuse(bytes, "avcC profile is incompatible with an SPS");
	expect(await verifyVideoFile(source, 15)).toMatchObject({ duration: 4 });
});

test("refuses an interlaced SPS that claims frame-only coding", async () => {
	const bytes = rewrite(await readFile(m1MbaffPath), avcC, (config) => {
		const changed = Buffer.from(config);
		changed[10] |= 0x08; // First SPS constraint_set4_flag.
		return changed;
	});
	await refuse(bytes, "SPS profile requires frame-only coding");
});

test("refuses B slices when the SPS claims the no-B-slice constraint", async () => {
	const bytes = rewrite(m1Clip(), avcC, (config) => {
		const changed = Buffer.from(config);
		changed[10] |= 0x04; // First SPS constraint_set5_flag.
		return changed;
	});
	await refuse(bytes, "slice type");
});

async function admitAvc(bytes: Buffer) {
	await Bun.write(source, bytes);
	expect(await prepareMp4(source)).toMatchObject({ bytes: bytes.length, duration: 4 });
	await prepareMp4(source, { cleanedPath });
	const output = await readFile(cleanedPath);
	expect(payload(output, avcC)).toEqual(payload(bytes, avcC));
	expect(await verifyVideoFile(cleanedPath, 15)).toMatchObject({ duration: 4 });
	await unlink(cleanedPath);
}

test("admits High 10 Intra IDRs and refuses a non-IDR I slice", async () => {
	const anchor = await readFile(budgetAnchorPath);
	const config = payload(anchor, avcC);
	const idrs = fixtureSamples(anchor)
		.flatMap(sampleNals)
		.filter((unit) => nalType(unit) === 5);
	expect(idrs).toHaveLength(2);
	const layout = setField(
		replaceBox(replaceBox(m1Clip(), `${stbl}/ctts`, null), `${stbl}/stss`, null),
		edit,
		12,
		0,
	);
	const intra = replaceBox(
		rewrite(layout, avcC, () => config),
		`${avc1}/btrt`,
		null,
	);
	const samples = Array.from({ length: 96 }, (_, i) => idrs[i % idrs.length]);
	await admitAvc(clipWithSamples(samples, { source: intra }));

	// An I slice with frame_num 1, no reference marking and opaque CABAC data.
	// Replace a later sample so the scan must check beyond the first IDR.
	samples[1] = nal(Buffer.from("01888d7f4080", "hex"));
	const nonIdr = clipWithSamples(samples, { source: intra });
	await refuse(nonIdr, "High 10 Intra requires IDR pictures");
	expect(await verifyVideoFile(source, 15)).toMatchObject({ duration: 4 });
});

test("refuses High 10 Intra compatibility with a nonzero reference frame count", async () => {
	const bytes = rewrite(m1Clip(), avcC, (config) => {
		config[10] |= 0x10; // Claim in the SPS only.
		return config;
	});
	await refuse(bytes, "High 10 Intra SPS reference frame count");
	expect(await verifyVideoFile(source, 15)).toMatchObject({ duration: 4 });
});

test("admits Extended compatibility with Main CAVLC, including High avcC", async () => {
	const bytes = rewrite(await readFile(m1MainCavlcPath), avcC, (config) => {
		config[2] |= 0x20;
		config[10] |= 0x20;
		return config;
	});
	await admitAvc(bytes);
	const high = rewrite(bytes, avcC, (config) => {
		config[1] = 100;
		config[2] = 0; // High cannot advertise the Main or Extended constraint flag.
		return config;
	});
	await admitAvc(high);
});

test("refuses Extended compatibility with Main CABAC and admits ordinary Main CABAC", async () => {
	const bytes = await readFile(m1MainCabacPath);
	await admitAvc(bytes);
	const falseClaim = rewrite(bytes, avcC, (config) => {
		config[10] |= 0x20; // Claim in the SPS only.
		return config;
	});
	await refuse(falseClaim, "Extended PPS entropy coding");
	expect(await verifyVideoFile(source, 15)).toMatchObject({ duration: 4 });
});

test("cleaning off keeps the admitted bytes, including metadata and credentials", async () => {
	const bytes = afterFileType(m1Clip(), c2paBox(256));
	await Bun.write(source, bytes);
	expect(await prepareMp4(source)).toMatchObject({ bytes: bytes.length });
	expect(await readFile(source)).toEqual(bytes);
	await expect(verifyVideoFile(source, cleaned)).rejects.toThrow("unexpected top-level box");
});

test("admits a self-contained unprotected metadata item and drops it only when cleaning", async () => {
	const bytes = appendChild(
		m1Clip(),
		trak,
		box(
			"meta",
			words(0),
			itemLocation(1),
			itemInfo(0),
			box("dinf", box("dref", words(0, 1), box("url ", words(1)))),
		),
	);
	await Bun.write(source, bytes);
	expect((await prepareMp4(source)).bytes).toBe(bytes.length);
	await prepareMp4(source, { cleanedPath });
	expect((await readFile(cleanedPath)).includes("text/plain")).toBe(false);
	expect(await readFile(source)).toEqual(bytes);
});

test("refuses empty metadata references and requires the self-contained URL layout", async () => {
	const withReferences = (dref: Buffer) =>
		appendChild(m1Clip(), trak, box("meta", words(0), box("dinf", dref)));
	await refuse(withReferences(box("dref", words(0, 0))), "metadata data reference count");
	await refuse(
		withReferences(box("dref", words(0, 1), box("urn ", words(1)))),
		"external metadata data reference",
	);
});

test("never overwrites a destination", async () => {
	await Bun.write(cleanedPath, "owned by another preparation");
	await expect(prepareMp4(m1ClipPath, { cleanedPath })).rejects.toThrow("EEXIST");
	expect(await Bun.file(cleanedPath).text()).toBe("owned by another preparation");
});

test("cleans up the partially written file on ENOSPC", async () => {
	const writeError = Object.assign(new Error("Fixture volume is full"), { code: "ENOSPC" });
	const write = spyOn(positionalIo, "writeAt").mockImplementationOnce(async (file) => {
		await file.writeFile("partial");
		throw writeError;
	});
	try {
		await expect(prepareMp4(m1ClipPath, { cleanedPath })).rejects.toMatchObject({ code: "ENOSPC" });
		await expect(stat(cleanedPath)).rejects.toThrow("ENOENT");
		expect((await stat(m1ClipPath)).isFile()).toBe(true);
	} finally {
		write.mockRestore();
	}
});

test("refuses a copy whose coded bytes differ from the source", async () => {
	const writeAt = positionalIo.writeAt;
	let writes = 0;
	const write = spyOn(positionalIo, "writeAt").mockImplementation(
		async (file, at, bytes, deadline) => {
			if (++writes === 4) {
				bytes = Buffer.from(bytes);
				bytes[bytes.length - 1] ^= 1;
			}
			await writeAt(file, at, bytes, deadline);
		},
	);
	try {
		await expect(prepareMp4(m1ClipPath, { cleanedPath })).rejects.toThrow(
			"prepared sample differs from source",
		);
		await expect(stat(cleanedPath)).rejects.toThrow("ENOENT");
	} finally {
		write.mockRestore();
	}
});

test("separates the maximum attached and sent sizes", async () => {
	const bytes = m1Clip();
	const padTo = async (size: number) => {
		await Bun.write(
			source,
			Buffer.concat([bytes, words(size - bytes.length), Buffer.from("free")]),
		);
		await truncate(source, size);
	};
	await padTo(mp4SentByteLimit);
	expect((await prepareMp4(source)).bytes).toBe(mp4SentByteLimit);
	await padTo(mp4SentByteLimit + 1);
	await expect(prepareMp4(source)).rejects.toThrow("original file size");
	await padTo(mp4AttachedByteLimit);
	expect((await prepareMp4(source, { cleanedPath })).bytes).toBeLessThan(mp4SentByteLimit);
	await padTo(mp4AttachedByteLimit + 1);
	await expect(prepareMp4(source)).rejects.toThrow("file size");
});

test("enforces the exact input edges, area and ratios", async () => {
	expect(inputPictureFits(854, 480)).toBe(true);
	expect(inputPictureFits(848, 480)).toBe(false);
	expect(inputPictureFits(1472, 588)).toBe(false);
	expect(inputPictureFits(1470, 588)).toBe(true);
	expect(inputPictureFits(3840, 2304)).toBe(true);
	expect(inputPictureFits(3842, 2304)).toBe(false);
	expect(inputPictureFits(294, 1472)).toBe(false);
	const low = replaceBox(retimeClip(h264Aac(), 2), "moov/trak#1", null);
	await refuse(low, "picture size");
});

test("uses the media duration without an edit, even with a rounded movie timescale", async () => {
	const bytes = replaceBox(m1Clip(), `${trak}/edts`, null);
	await Bun.write(
		source,
		rewrite(bytes, `${stbl}/ctts`, () => words(0, 1, 96, 12)),
	);
	expect((await prepareMp4(source, { cleanedPath })).duration).toBe(4);
	expect((await verifyVideoFile(cleanedPath, 15)).duration).toBeGreaterThan(4);
});

for (const wide of [false, true]) {
	test(`removes only user SEI from uniform multi-sample chunks with ${wide ? "co64" : "stco"}`, async () => {
		const samples = fixtureSamples();
		const expected = samples.map((sample, i) => {
			const coded = i ? sample : sample.subarray(4 + sample.readUInt32BE());
			const keptSei = nal(Buffer.of(6, 6, 1, 0xc4, 0x80));
			return Buffer.concat([keptSei, coded]);
		});
		const size = Math.max(...expected.map((sample) => sample.length)) + 128;
		const uniform = expected.map((sample, i) => {
			// A filler NAL accounts for all other bytes. Keep it byte-for-byte.
			const padding = size - sample.length - (i ? 0 : nal(userSei()).length);
			const filler = Buffer.alloc(padding - 4, 0xff);
			filler[0] = 12;
			filler[filler.length - 1] = 0x80;
			expected[i] = Buffer.concat([sample, nal(filler)]);
			return i ? expected[i] : Buffer.concat([nal(userSei()), expected[i]]);
		});
		const bytes = clipWithSamples(uniform, { wide, fixed: true });
		expect(payload(bytes, `${stbl}/stsz`).readUInt32BE(4)).toBe(size);
		await Bun.write(source, moveMovieAfterMedia(bytes));
		await prepareMp4(source, { cleanedPath });
		const output = await readFile(cleanedPath);
		expect(payload(output, `${stbl}/${wide ? "co64" : "stco"}`).readUInt32BE(4)).toBe(2);
		expect(payload(output, `${stbl}/stsz`)).toEqual(
			words(0, 0, 96, ...expected.map((sample) => sample.length)),
		);
		expect(payload(output, "mdat")).toEqual(Buffer.concat(expected));
		expect(output.includes("M1-unreferenced-media")).toBe(false);
	});
}

test("rebuilds separate mdats in file order and checks picture identity in decode order", async () => {
	const samples = fixtureSamples();
	// Pictures 62 and 92 have the same slice identity after frame_num and POC wrap.
	// Their chunks are adjacent on disk but the sample table keeps them apart in decode order.
	const chunks = [
		samples.slice(0, 62),
		samples.slice(62, 63),
		samples.slice(63, 92),
		samples.slice(92),
	];
	const { ftyp, moov } = fixtureLayout({
		sizes: samples.map((sample) => sample.length),
		chunkCounts: chunks.map((chunk) => chunk.length),
	});
	const offsets = `${stbl}/stco`;
	const order = [1, 3, 0, 2];
	const media = order.map((index) => box("mdat", ...chunks[index]));
	let bytes = Buffer.concat([ftyp, moov, ...media]);
	let position = ftyp.length + moov.length;
	for (const [i, index] of order.entries()) {
		bytes = setField(bytes, offsets, 8 + index * 4, position + 8);
		position += media[i].length;
	}
	await Bun.write(source, bytes);
	expect(await prepareMp4(source)).toMatchObject({ bytes: bytes.length });
	await prepareMp4(source, { cleanedPath });
	const output = await readFile(cleanedPath);
	const table = payload(output, offsets);
	expect(table.readUInt32BE(8 + 3 * 4) - table.readUInt32BE(8 + 1 * 4)).toBe(samples[62].length);
	const first = samples[0];
	samples[0] = first.subarray(4 + first.readUInt32BE());
	expect(payload(output, "mdat")).toEqual(
		Buffer.concat([
			samples[62],
			...samples.slice(92),
			...samples.slice(0, 62),
			...samples.slice(63, 92),
		]),
	);
});

const append = (data: Buffer) => Buffer.concat([data, Buffer.of(0x41)]);

const groupBoxes = [
	box("sgpd", words(0x01000000), Buffer.from("roll"), words(2, 1), Buffer.from([0xff, 0xff])),
	box("sbgp", words(0), Buffer.from("roll"), words(1, 96, 1)),
	box("sdtp", Buffer.alloc(100)),
];

const withGroups = () =>
	groupBoxes.reduce((bytes, child) => appendChild(bytes, stbl, child), m1Clip());
const withClap = () => appendChild(m1Clip(), avc1, box("clap", words(854, 1, 480, 1, 0, 1, 0, 1)));
const withColr = () =>
	appendChild(m1Clip(), avc1, box("colr", Buffer.from("nclx"), Buffer.of(0, 1, 0, 1, 0, 1, 0)));
const shortEditLongMedia = () => {
	const bytes = retimeClip(m1Clip(), 4);
	// A short presentation must not hide the 16-second media timeline.
	return setField(setField(bytes, "moov/mvhd", 16, 4000), edit, 8, 4000);
};

test.each<[string, () => Buffer, string]>([
	["audio track", () => retimeClip(h264Aac(), 2), "one video track"],
	[
		"foreign major brand",
		() =>
			rewrite(m1Clip(), "ftyp", (data) => {
				data.write("qt  ");
				return data;
			}),
		"file type",
	],
	[
		"foreign compatible brand",
		() => rewrite(m1Clip(), "ftyp", (data) => Buffer.concat([data, Buffer.from("qt  ")])),
		"compatible file brand",
	],
	["top-level meta", () => afterFileType(m1Clip(), box("meta")), "unexpected top-level box"],
	[
		"outside data",
		() => setField(m1Clip(), `${mdia}/minf/dinf/dref/url `, 0, 0),
		"external media reference",
	],
	[
		"other UUID",
		() => afterFileType(m1Clip(), c2paBox(256, { extendedType: "ab".repeat(16) })),
		"uuid at the top level",
	],
	[
		"second credential store",
		() => afterFileType(m1Clip(), c2paBox(256), c2paBox(256)),
		"one content credentials box",
	],
	[
		"misplaced credential store",
		() => Buffer.concat([m1Clip(), c2paBox(256)]),
		"content credentials position",
	],
	[
		"nested credential store",
		() => appendChild(m1Clip(), "moov", box("udta", c2paBox(256))),
		"unsupported metadata box",
	],
	[
		"nested JUMBF",
		() => appendChild(m1Clip(), trak, box("meta", words(0), box("jumb"))),
		"unsupported metadata box",
	],
	[
		"external metadata URL",
		() =>
			appendChild(
				m1Clip(),
				trak,
				box(
					"meta",
					words(0),
					box(
						"dinf",
						box("dref", words(0, 1), box("url ", words(0), Buffer.from("reference.mp4\0"))),
					),
				),
			),
		"external metadata data reference",
	],
	[
		"external metadata item location",
		() => appendChild(m1Clip(), trak, box("meta", words(0), itemLocation(1))),
		"external metadata item",
	],
	[
		"metadata item protection table",
		() =>
			appendChild(
				m1Clip(),
				trak,
				box("meta", words(0), box("ipro", words(0), u16(1), box("sinf"))),
			),
		"protected metadata item",
	],
	[
		"protected metadata item entry",
		() => appendChild(m1Clip(), trak, box("meta", words(0), itemInfo(1))),
		"protected metadata item",
	],
	["chapters", () => appendChild(m1Clip(), trak, box("tref")), "unexpected child in trak"],
	["language box", () => appendChild(m1Clip(), mdia, box("elng")), "unexpected child in mdia"],
	[
		"compact sizes",
		() => replaceBox(m1Clip(), `${stbl}/stsz`, box("stz2")),
		"unexpected child in stbl",
	],
	[
		"unlisted sample child",
		() => appendChild(m1Clip(), avc1, box("xtra")),
		"unexpected child in avc1",
	],
	[
		"embedded color profile",
		() => appendChild(m1Clip(), avc1, box("colr", Buffer.from("prof"))),
		"colr layout",
	],
	["HDR color", () => setField(withColr(), `${avc1}/colr`, 6, 16, 2), "HDR or unknown transfer"],
	[
		"unknown sample group",
		() =>
			rewrite(withGroups(), `${stbl}/sgpd`, (data) => {
				data.write("rap ", 4);
				return data;
			}),
		"sample group",
	],
	[
		"duplicate sample group",
		() => appendChild(withGroups(), stbl, groupBoxes[0]),
		"duplicate sgpd",
	],
	["bad sync index", () => setField(m1Clip(), `${stbl}/stss`, 8, 0), "stss entries"],
	[
		"reserved dependency",
		() => setField(withGroups(), `${stbl}/sdtp`, 4, 0x30000000),
		"sdtp entries",
	],
	["bad description length", () => setField(withGroups(), `${stbl}/sgpd`, 8, 3), "sgpd entries"],
	["bad description index", () => setField(withGroups(), `${stbl}/sbgp`, 16, 2), "sbgp entries"],
	["too many mapped samples", () => setField(withGroups(), `${stbl}/sbgp`, 12, 97), "sbgp entries"],
	["trailing AVC byte", () => rewrite(m1Clip(), avcC, append), "avcC extension"],
	[
		"leading empty edit",
		() =>
			rewrite(m1Clip(), edit, (data) =>
				Buffer.concat([words(0, 2, 100, 0xffffffff, 0x10000), data.subarray(8)]),
			),
		"leading empty edit",
	],
	["long media behind short edit", shortEditLongMedia, "media duration"],
	[
		"short presentation behind a rounded movie header",
		() => setField(m1Clip(), edit, 8, 3999),
		"presented duration",
	],
	["short movie", () => retimeClip(m1Clip(), 39, 40), "movie duration"],
	["long movie", () => retimeClip(m1Clip(), 151, 40), "movie duration"],
	["low mean frame rate", () => retimeClip(m1Clip(), 1001, 1000), "mean frame rate"],
	["too many samples", () => setField(m1Clip(), `${stbl}/stsz`, 8, 901), "sample count"],
	[
		"oversized sample",
		() => setField(m1Clip(), `${stbl}/stsz`, 12, 8 * 1024 * 1024 + 1),
		"sample over 8 MiB",
	],
	[
		"oversized moov",
		() => appendChild(m1Clip(), "moov", box("free", Buffer.alloc(4 * 1024 * 1024))),
		"movie box over 4 MiB",
	],
	["WebM", () => Buffer.from("1a45dfa3874282847765626d", "hex"), "webm container"],
	["Matroska", () => Buffer.from("1a45dfa38b4282886d6174726f736b61", "hex"), "matroska container"],
])("refuses %s in both modes", async (_name, bytes, detail) => {
	await refuse(bytes(), detail);
});

test("refuses truncation with the distinct typed error", async () => {
	await refuse(m1Clip().subarray(0, -1), TruncatedVideoError);
	await refuse(Buffer.concat([m1Clip(), Buffer.of(1, 2, 3)]), TruncatedVideoError);
});

for (const type of ["moof", "mvex", "sidx", "styp", "mfra", "pssh"]) {
	test(`refuses top-level ${type}`, () =>
		refuse(
			afterFileType(m1Clip(), box(type)),
			type === "moof" ? "fragmented MP4" : "unexpected top-level box",
		));
}

for (const type of ["encv", "enca", "sinf", "senc", "saiz", "saio"]) {
	test(`refuses sample encryption box ${type}`, () =>
		refuse(appendChild(m1Clip(), stbl, box(type)), "unexpected child in stbl"));
}

for (const [path, fixture] of [
	["moov/mvhd", m1Clip],
	[`${trak}/tkhd`, m1Clip],
	[`${mdia}/mdhd`, m1Clip],
	[`${mdia}/minf/vmhd`, m1Clip],
	[`${avc1}/pasp`, m1Clip],
	[`${avc1}/btrt`, m1Clip],
	[`${avc1}/clap`, withClap],
	[`${avc1}/colr`, withColr],
	[`${stbl}/stss`, withGroups],
	[`${stbl}/sdtp`, withGroups],
	[`${stbl}/sgpd`, withGroups],
	[`${stbl}/sbgp`, withGroups],
	[`${stbl}/stts`, m1Clip],
	[`${stbl}/ctts`, m1Clip],
	[`${stbl}/stsc`, m1Clip],
	[edit, m1Clip],
] as const) {
	const type = path.slice(path.lastIndexOf("/") + 1);
	test(`refuses trailing bytes in ${type}`, () =>
		refuse(rewrite(fixture(), path, append), type === "elst" ? "edit list shape" : type));
}

test("refuses nonzero flags in a retained table that Gallery Save accepts", async () => {
	const bytes = setField(m1Clip(), `${stbl}/stts`, 0, 1);
	await refuse(bytes, "stts version or flags");
	expect(await verifyVideoFile(source, 15)).toMatchObject({ duration: 4 });
});

const allowedNalTypes = new Set([1, 5, 6, 7, 8, 9, 10, 11, 12]);
for (let type = 0; type < 32; type++) {
	if (allowedNalTypes.has(type)) continue;
	test(`refuses NAL unit type ${type}`, () =>
		refuse(
			firstSample((sample) => Buffer.concat([nal(Buffer.of(type, 0x80)), sample])),
			"unsupported NAL type",
		));
}

for (const [name, bytes, detail] of [
	["HDR10+ and captions", Buffer.of(6, 4, 1, 1, 0x80), "unsupported SEI payload type"],
	["mastering display", Buffer.of(6, 137, 1, 1, 0x80), "unsupported SEI payload type"],
	["content light level", Buffer.of(6, 144, 1, 1, 0x80), "unsupported SEI payload type"],
	["extended unknown type", Buffer.of(6, 255, 1, 1, 1, 0x80), "unsupported SEI payload type"],
	[
		"mixed SEI",
		Buffer.concat([userSei().subarray(0, -1), Buffer.of(1, 0, 0x80)]),
		"mixed user-data SEI",
	],
	["short SEI data", Buffer.of(6, 5, 16, 0x80), "SEI payload exceeds"],
	["short SEI UUID", Buffer.of(6, 5, 1, 1, 0x80), "SEI payload is too short"],
	["overlong buffering period", Buffer.of(6, 0, 2, 0xc0, 0x80, 0x80), "SEI payload alignment"],
	["unknown buffering period SPS", Buffer.of(6, 0, 1, 0x50, 0x80), "SEI sequence parameter set"],
	["unexpected timing payload", Buffer.of(6, 1, 1, 0x80, 0x80), "SEI payload alignment"],
	["truncated recovery point", Buffer.of(6, 6, 1, 0x00, 0x80), "SEI payload ends early"],
	["bad recovery point alignment", Buffer.of(6, 6, 1, 0xc0, 0x80), "SEI payload alignment"],
	[
		"recovery frame outside MaxFrameNum",
		Buffer.of(6, 6, 2, 0x08, 0xa2, 0x80),
		"SEI recovery frame count",
	],
	[
		"recovery point indicates changing groups in a single-group stream",
		Buffer.of(6, 6, 1, 0xcc, 0x80),
		"SEI recovery slice group",
	],
	[
		"malformed SEI escape",
		Buffer.of(6, 1, 4, 0, 0, 3, 4, 0x80),
		"invalid SEI emulation prevention",
	],
	["missing SEI escape", Buffer.of(6, 1, 3, 0, 0, 1, 0x80), "missing SEI emulation prevention"],
	["bad SEI trailing bits", Buffer.of(6, 1, 0, 0), "SEI trailing bits"],
	["invalid first filler byte", Buffer.of(12, 0x7f, 0xff, 0x80), "filler NAL payload"],
	["missing filler trailing bits", Buffer.of(12, 0xff, 0xff), "filler NAL payload"],
	["filler metadata", Buffer.of(12, 0xff, 0xa5, 0x80), "filler NAL payload"],
	["changed SPS", Buffer.of(0x67, 0xff), "in-band parameter set"],
	["changed PPS", Buffer.of(0x68, 0xff), "in-band parameter set"],
	["malformed delimiter", Buffer.of(9, 0x81), "access unit delimiter"],
	["malformed end marker", Buffer.of(10, 0x80), "end marker NAL"],
	["forbidden bit", Buffer.of(0x81, 0x80), "forbidden NAL header bit"],
	["malformed slice", Buffer.of(0x65, 0, 0, 1), "missing NAL emulation prevention"],
	["IDR with a non-intra slice type", Buffer.of(0x65, 0xff), "slice type"],
] as const) {
	test(`refuses ${name}`, () =>
		refuse(
			firstSample((sample) =>
				(bytes[0] & 31) === 10 || (bytes[0] & 31) === 12
					? Buffer.concat([sample, nal(bytes)])
					: Buffer.concat([nal(bytes), sample]),
			),
			detail,
		));
}

test("refuses invalid NAL lengths and samples without a coded picture", async () => {
	await refuse(
		firstSample(() => Buffer.of(0, 0)),
		"NAL length prefix ends early",
	);
	await refuse(
		firstSample(() => Buffer.concat([words(5), Buffer.of(6, 0x80)])),
		"NAL length exceeds its sample",
	);
	await refuse(
		firstSample(() => words(0)),
		"NAL length exceeds its sample",
	);
	await refuse(
		firstSample(() => nal(userSei())),
		"sample lacks a coded picture",
	);
	await refuse(
		firstSample(() => nal(Buffer.of(9, 0x10))),
		"sample lacks a coded picture",
	);
});

function replacePps(unit: Buffer) {
	return rewrite(m1Clip(), avcC, (config) => {
		const ppsSizeAt = 9 + config.readUInt16BE(6);
		const ppsEnd = ppsSizeAt + 2 + config.readUInt16BE(ppsSizeAt);
		return Buffer.concat([
			config.subarray(0, ppsSizeAt),
			u16(unit.length),
			unit,
			config.subarray(ppsEnd),
		]);
	});
}

test("refuses a truncated PPS and extra bytes after a valid PPS", async () => {
	await refuse(replacePps(Buffer.of(0x68, 0xc0)), "PPS ends early");
	const config = payload(m1Clip(), avcC);
	const ppsSizeAt = 9 + config.readUInt16BE(6);
	const unit = config.subarray(ppsSizeAt + 2, ppsSizeAt + 2 + config.readUInt16BE(ppsSizeAt));
	await refuse(replacePps(Buffer.concat([unit, Buffer.of(0x42)])), "PPS trailing bits");
});

test("accepts retained SEI, matching in-band sets and emulation prevention", async () => {
	const config = payload(m1Clip(), avcC);
	const spsEnd = 8 + config.readUInt16BE(6);
	const ppsEnd = spsEnd + 3 + config.readUInt16BE(spsEnd + 1);
	const keep = [
		Buffer.of(9, 0x10),
		config.subarray(8, spsEnd),
		config.subarray(spsEnd + 3, ppsEnd),
		Buffer.of(6, 6, 1, 0xc4, 0x80),
	].map(nal);
	const removed = nal(Buffer.from([6, 5, 19, ...Array<number>(16).fill(0x5a), 0, 0, 3, 1, 0x80]));
	const bytes = firstSample((sample) => Buffer.concat([...keep, removed, sample]));
	await Bun.write(source, bytes);
	expect(await verifyVideoFile(source, original)).toMatchObject({ duration: 4 });
	await prepareMp4(source, { cleanedPath });
	expect(
		payload(await readFile(cleanedPath), "mdat").subarray(0, Buffer.concat(keep).length),
	).toEqual(Buffer.concat(keep));
});

test("validates SEI delay lengths and picture structure against the active SPS", async () => {
	const bytes = await readFile(m1MultislicePath);
	const samples = fixtureSamples(bytes);
	const [buffering, userData, timing, ...slices] = sampleNals(samples[0]);
	expect([buffering[5], userData[5], timing[5]]).toEqual([0, 5, 1]);
	const withTiming = (timingNal: Buffer) =>
		clipWithSamples(
			[Buffer.concat([buffering, userData, timingNal, ...slices]), ...samples.slice(1)],
			{ source: bytes },
		);
	await refuse(withTiming(nal(Buffer.from("060102000080", "hex"))), "SEI payload ends early");
	await refuse(withTiming(nal(Buffer.from("06010400004a4080", "hex"))), "SEI picture structure");
});

test("the cleaned profile separately refuses loose bytes in its single mdat", async () => {
	const bytes = withGroups();
	await Bun.write(source, bytes);
	await prepareMp4(source, { cleanedPath });
	await Bun.write(cleanedPath, rewrite(await readFile(cleanedPath), "mdat", append));
	await expect(verifyVideoFile(cleanedPath, cleaned)).rejects.toThrow("unpadded media data");
});

test("the cleaned profile separately refuses retained dates and descriptive fields", async () => {
	await prepareMp4(m1ClipPath, { cleanedPath });
	const bytes = await readFile(cleanedPath);
	for (const [changed, reason] of [
		[setField(bytes, "moov/mvhd", 4, 1), "mvhd dates"],
		[setField(bytes, `${trak}/tkhd`, 8, 1), "tkhd dates"],
		[setField(bytes, `${mdia}/mdhd`, 4, 1), "mdhd dates"],
		[setField(bytes, `${mdia}/hdlr`, 12, 1), "hdlr still carries metadata"],
		[setField(bytes, avc1, 42, 0x01410000), "avc1 compressor name"],
		[appendChild(bytes, "moov", box("udta")), "unexpected child in moov"],
	] as const) {
		await Bun.write(cleanedPath, changed);
		await expect(verifyVideoFile(cleanedPath, cleaned)).rejects.toThrow(reason);
	}
});

test("admission returns a fixed refusal independent of an unrecognized box name", async () => {
	const bytes = appendChild(m1Clip(), "moov", box("name"));
	await Bun.write(source, bytes);
	try {
		await prepareMp4(source);
		throw new Error("Expected admission refusal");
	} catch (error) {
		expect(error).toBeInstanceOf(UnsupportedVideoError);
		expect(String(error)).not.toContain("name");
	}
});

const textTag = (type: string, value: string) =>
	box(type, box("data", words(1, 0), Buffer.from(value)));

test.skipIf(!exifTool)(
	"ExifTool sees planted movie and track metadata only on the source",
	async () => {
		const handler = rewrite(m1Clip(), `${mdia}/hdlr`, (data) =>
			Buffer.concat([data.subarray(0, 24), Buffer.from("M1-handler-marker\0")]),
		);
		let bytes = rewrite(handler, avc1, (data) => {
			data.fill(0, 42, 74);
			const length = data.write("M1-compressor-marker", 43);
			data[42] = length;
			return data;
		});
		for (const type of ["moov/mvhd", `${trak}/tkhd`, `${mdia}/mdhd`])
			for (const date of [4, 8]) bytes = setField(bytes, type, date, 3_720_000_000);
		const coords = Buffer.from("+12.3456-098.7654+001.000/");
		bytes = appendChild(
			bytes,
			"moov/udta",
			box("©xyz", Buffer.of(0, coords.length, 0x15, 0xc7), coords),
		);
		bytes = appendChild(bytes, "moov/udta/meta/ilst", textTag("©nam", "M1-title-marker"));
		bytes = appendChild(bytes, trak, box("udta", box("name", Buffer.from("M1-track-marker"))));
		bytes = appendChild(bytes, "moov", box("iods", Buffer.from("M1-iods-marker")));
		bytes = appendChild(bytes, "moov", box("wide", Buffer.from("M1-wide-marker")));
		const credentials = c2paBox(256);
		credentials.write("M1-credentials-marker", 150);
		bytes = afterFileType(bytes, credentials, box("skip", Buffer.from("M1-skip-marker")));
		bytes = rewrite(bytes, "mdat", (data) =>
			Buffer.concat([data, Buffer.from("M1-unused-marker")]),
		);
		await Bun.write(source, bytes);
		await prepareMp4(source, { cleanedPath });
		const tags = (path: string) => {
			if (!exifTool) throw new Error("ExifTool path is required");
			const result = Bun.spawnSync(["perl", exifTool, "-G1", "-a", "-s", path], { timeout: 5000 });
			expect(result.success).toBe(true);
			expect(result.stderr.toString()).toBe("");
			return result.stdout.toString();
		};
		const before = tags(source);
		const after = tags(cleanedPath);
		for (const marker of [
			"M1-handler-marker",
			"M1-compressor-marker",
			"M1-title-marker",
			"GPSCoordinates",
			"2021:",
		]) {
			expect(before).toContain(marker);
			expect(after).not.toContain(marker);
		}
		const output = await readFile(cleanedPath);
		for (const marker of [
			"M1-handler-marker",
			"M1-compressor-marker",
			"M1-title-marker",
			"M1-track-marker",
			"M1-iods-marker",
			"M1-wide-marker",
			"M1-skip-marker",
			"M1-credentials-marker",
			"M1-unused-marker",
			coords.toString(),
			"x264",
		]) {
			expect(bytes.includes(marker)).toBe(true);
			expect(output.includes(marker)).toBe(false);
		}
		expect(topLevelBox(output, "ftyp")).toEqual(topLevelBox(bytes, "ftyp"));
		expect(await readFile(source)).toEqual(bytes);
	},
);
