import { expect, test } from "bun:test";
import { fixtureSamples, nal } from "../../../../../tests/fixtures/video/m1-mp4";
import { budgetAnchorPath } from "../../../../../tests/fixtures/video/m1-mp4-bounds";
import {
	declareAvcSize,
	h264Aac,
	locate,
	payload,
	rewrite,
	topLevelBox,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { recordedMovie } from "../../../../../tests/fixtures/video/real-clips";
import { checkAacConfig } from "./aac";
import { checkAvcConfig, readSps } from "./avc";
import { scanAvcSample } from "./avc-samples";
import { readSlice } from "./avc-slice";
import { UnsupportedVideoError } from "./errors";
import {
	happyWanPreviewTrial,
	saveProfile,
	seedanceProPreviewTrial,
	type VideoProfile,
} from "./limits";
import { parseMovie } from "./mp4";

// Copied from tests/fixtures/video/h264-aac.mp4: High profile 96×64 and AAC-LC 48 kHz mono.
const fixtureAvcC = Buffer.from(
	"0164000affe100186764000aacd94626c044000003000400000300603c48965801000668ebe3cb22c0fdf8f800",
	"hex",
);
const fixtureEsds = Buffer.from(
	"0000000003808080250002000480808017401500000000011131000111310580808005118856e500068080800102",
	"hex",
);

type Sps = {
	id?: number;
	level?: number;
	profile?: number;
	constraints?: number;
	chroma?: number;
	depth?: number;
	scaling?: boolean;
	transformBypass?: boolean;
	maxReferences?: number;
	direct8x8?: boolean;
	fields?: boolean;
	width: number;
	height: number;
	crop?: [number, number, number, number];
	/** VUI with a 255 aspect ratio, overscan and signal type, and a colour description when `transfer` is set. */
	vui?: { transfer?: number; buffering?: [reorder: number, frames: number] };
};
function bitWriter() {
	const bits: number[] = [];
	const put = (value: number, count: number) => {
		for (let i = count - 1; i >= 0; i--) bits.push(Math.floor(value / 2 ** i) % 2);
	};
	const ue = (value: number) => {
		const code = value + 1;
		const length = Math.floor(Math.log2(code));
		put(0, length);
		put(code, length + 1);
	};
	return {
		put,
		ue,
		se: (value: number) => ue(value > 0 ? 2 * value - 1 : -2 * value),
		bytes() {
			bits.push(1);
			while (bits.length % 8) bits.push(0);
			const out: number[] = [];
			for (let i = 0; i < bits.length; i += 8)
				out.push(Number.parseInt(bits.slice(i, i + 8).join(""), 2));
			return out;
		},
	};
}
/** A minimal SPS NAL unit, with emulation prevention applied. */
function sps({
	id = 0,
	level = 40,
	profile = 100,
	constraints = 0,
	chroma = 1,
	depth = 8,
	scaling,
	transformBypass = false,
	maxReferences = 1,
	direct8x8 = true,
	fields = false,
	width,
	height,
	crop,
	vui,
}: Sps) {
	const w = bitWriter();
	w.put(profile, 8);
	w.put(constraints, 8);
	w.put(level, 8);
	w.ue(id);
	if (profile >= 100) {
		w.ue(chroma);
		if (chroma === 3) w.put(0, 1);
		w.ue(depth - 8);
		w.ue(depth - 8);
		w.put(Number(transformBypass), 1);
		w.put(scaling ? 1 : 0, 1);
		if (scaling)
			for (let i = 0; i < 8; i++) {
				w.put(1, 1);
				for (let j = 0; j < (i < 6 ? 16 : 64); j++) w.se(j === 0 ? 8 : 0);
			}
	}
	w.ue(0);
	w.ue(2);
	w.ue(maxReferences);
	w.put(0, 1);
	w.ue(Math.ceil(width / 16) - 1);
	w.ue(Math.ceil(height / (fields ? 32 : 16)) - 1);
	w.put(fields ? 0 : 1, 1);
	if (fields) w.put(0, 1); // mb_adaptive_frame_field_flag
	w.put(Number(direct8x8), 1);
	w.put(crop ? 1 : 0, 1);
	for (const value of crop ?? []) w.ue(value);
	w.put(vui ? 1 : 0, 1);
	if (vui) {
		w.put(1, 1);
		w.put(255, 8);
		w.put(1, 16);
		w.put(1, 16);
		w.put(1, 1);
		w.put(0, 1);
		w.put(1, 1);
		w.put(5, 3);
		w.put(0, 1);
		w.put(vui.transfer === undefined ? 0 : 1, 1);
		if (vui.transfer !== undefined) {
			w.put(9, 8);
			w.put(vui.transfer, 8);
			w.put(9, 8);
		}
		w.put(0, 5); // no chroma location, timing, NAL or VCL HRD, or picture structure
		w.put(Number(Boolean(vui.buffering)), 1);
		if (vui.buffering) {
			w.put(1, 1); // motion_vectors_over_pic_boundaries_flag
			for (const value of [2, 1, 16, 16, ...vui.buffering]) w.ue(value);
		}
	}
	const raw = w.bytes();
	const escaped: number[] = [0x67];
	let zeros = 0;
	for (const byte of raw) {
		if (zeros >= 2 && byte <= 3) {
			escaped.push(3);
			zeros = 0;
		}
		escaped.push(byte);
		zeros = byte === 0 ? zeros + 1 : 0;
	}
	return Buffer.from(escaped);
}
const pps = Buffer.from([0x68, 0xeb, 0xe3, 0xcb, 0x22, 0xc0]);
function avcC(spsUnits: Buffer[], ppsUnits: Buffer[] = [pps]) {
	const unit = (nal: Buffer) => [nal.length >> 8, nal.length & 0xff, ...nal];
	return Buffer.from([
		1,
		100,
		0,
		40,
		0xff,
		0xe0 | spsUnits.length,
		...spsUnits.flatMap(unit),
		ppsUnits.length,
		...ppsUnits.flatMap(unit),
	]);
}
function esds({ oti = 0x40, asc = [0x11, 0x90] }: { oti?: number; asc?: number[] }) {
	const decoder = [oti, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x05, asc.length, ...asc];
	const es = [0, 1, 0, 0x04, decoder.length, ...decoder];
	return Buffer.from([0, 0, 0, 0, 0x03, es.length, ...es]);
}
/**
 * AudioSpecificConfig bits: object type, rate index (with optional explicit rate), channels,
 * then GASpecificConfig's frameLengthFlag and two clear flags.
 */
function asc(type: number, index: number, channels: number, explicit = 0, shortFrames = false) {
	const w = bitWriter();
	w.put(type, 5);
	w.put(index, 4);
	if (index === 15) w.put(explicit, 24);
	w.put(channels, 4);
	w.put(shortFrames ? 0b100 : 0, 3);
	return w.bytes().slice(0, index === 15 ? 5 : 2);
}
const refuses = (work: () => unknown) => expect(work).toThrow(UnsupportedVideoError);

// PPS 0 names SPS 0 and uses CAVLC, one slice group and no weighted prediction.
const cavlcPps = Buffer.of(0x68, 0xce, 0x38, 0x80);

test.each([
	[66, 66, 0, true],
	[66, 77, 0x80, true],
	[77, 66, 0x40, true],
	[100, 66, 0x40, true],
	[100, 77, 0, true],
	[100, 100, 0, true],
	[66, 77, 0, false],
	[66, 100, 0, false],
	[77, 66, 0, false],
	[77, 100, 0, false],
	[100, 66, 0, false],
] as const)(
	"avcC profile %i with SPS profile %i and flags %i",
	(advertised, profile, constraints, compatible) => {
		const config = avcC([sps({ width: 96, height: 64, profile, constraints })], [cavlcPps]);
		config[1] = advertised;
		const upload = () => checkAvcConfig(config, 96, 64, true);
		if (compatible) expect(upload).not.toThrow();
		else expect(upload).toThrow("avcC profile is incompatible with an SPS");
		expect(() => checkAvcConfig(config, 96, 64)).not.toThrow(); // Gallery Save profile
	},
);

test("the avcC profile must cover even an SPS unreferenced by any picture parameter set", () => {
	const size = { width: 96, height: 64 };
	const config = avcC(
		[sps({ ...size, profile: 77 }), sps({ ...size, profile: 66, id: 1 })],
		[cavlcPps],
	);
	expect(() => checkAvcConfig(config, 96, 64, true)).toThrow(
		"avcC profile is incompatible with an SPS",
	);
	const compatible = avcC(
		[sps({ ...size, profile: 77 }), sps({ ...size, profile: 66, constraints: 0x40, id: 1 })],
		[cavlcPps],
	);
	expect(() => checkAvcConfig(compatible, 96, 64, true)).not.toThrow();
});

test("High SPS cannot claim Baseline, Main or Extended compatibility with constraint flags", () => {
	for (const constraints of [0x80, 0x40, 0x20]) {
		const config = avcC([sps({ width: 96, height: 64, constraints })]);
		expect(() => checkAvcConfig(config, 96, 64, true)).toThrow("SPS profile constraint flags");
	}
});

test("Main SPS claiming Baseline compatibility cannot use CABAC", () => {
	const cabacPps = Buffer.from(cavlcPps);
	cabacPps[1] |= 0x20;
	const config = avcC([sps({ width: 96, height: 64, profile: 77, constraints: 0x80 })], [cabacPps]);
	config[1] = 66;
	expect(() => checkAvcConfig(config, 96, 64, true)).toThrow("Baseline PPS entropy coding");
});

test("Extended compatibility requires direct 8×8 inference", () => {
	const sequence = sps({ width: 96, height: 64, profile: 77, constraints: 0x20, direct8x8: false });
	const config = avcC([sequence], [cavlcPps]);
	expect(() => checkAvcConfig(config, 96, 64, true)).toThrow("Extended SPS direct 8x8 inference");
	expect(() => checkAvcConfig(config, 96, 64)).not.toThrow();
});

test.each([
	[{ transformBypass: true }, "High 10 Intra SPS transform bypass"],
	[{ vui: { buffering: [1, 0] } }, "High 10 Intra SPS buffering"],
	[{ vui: { buffering: [0, 1] } }, "High 10 Intra SPS buffering"],
] satisfies [Partial<Sps>, string][])("High 10 Intra SPS refuses %j", (options, reason) => {
	const intra = { width: 96, height: 64, constraints: 0x10, maxReferences: 0 };
	const config = avcC([sps({ ...intra, ...options })]);
	expect(() => checkAvcConfig(config, 96, 64, true)).toThrow(reason);
	expect(() => checkAvcConfig(config, 96, 64)).not.toThrow();
});

test("High 10 Intra compatibility permits VUI declaring zero buffering", () => {
	const config = avcC([
		sps({ width: 96, height: 64, constraints: 0x10, maxReferences: 0, vui: { buffering: [0, 0] } }),
	]);
	expect(() => checkAvcConfig(config, 96, 64, true)).not.toThrow();
});

test("High 10 Intra picture timing requires zero DPB output delay", async () => {
	// FFmpeg 9.1: color=black:size=854x480:rate=24, two frames, libx264,
	// yuv420p, CRF 35, keyint=1:nal-hrd=vbr:vbv-maxrate=1000:vbv-bufsize=1000.
	// This config shares its PPS with the all-IDR budget anchor.
	const config = Buffer.from(
		"0164101effe100206764101eacb81b07bcde022000000300200000060c08001e848003d09488500401000668ee0252c8b0fdf8f800",
		"hex",
	);
	const [sample] = fixtureSamples(Buffer.from(await Bun.file(budgetAnchorPath).arrayBuffer()));
	const idr = sample.subarray(4 + sample.readUInt32BE());
	const buffering = nal(Buffer.from("06000593c670465380", "hex"));
	const withDelay = (delay: number) =>
		Buffer.concat([buffering, nal(Buffer.of(6, 1, 2, 0, (delay << 5) | 0x10, 0x80)), idr]);
	const intra = checkAvcConfig(config, 854, 480, true);
	expect(() => scanAvcSample(withDelay(0), intra)).not.toThrow();
	expect(() => scanAvcSample(withDelay(1), intra)).toThrow("High 10 Intra SEI DPB output delay");
	config[2] = config[10] = 0;
	const ordinary = checkAvcConfig(config, 854, 480, true);
	expect(() => scanAvcSample(withDelay(1), ordinary)).not.toThrow();
});

test("only Baseline without Main compatibility can declare redundant pictures", () => {
	const size = { width: 96, height: 64 };
	const redundantPps = Buffer.from(cavlcPps);
	redundantPps[2] |= 1;
	const config = avcC([sps({ ...size, profile: 66 })], [redundantPps]);
	config[1] = 66;
	expect(() => checkAvcConfig(config, 96, 64, true)).not.toThrow();
	const constrained = avcC([sps({ ...size, profile: 66, constraints: 0x40 })], [redundantPps]);
	constrained[1] = 77;
	expect(() => checkAvcConfig(constrained, 96, 64, true)).toThrow("PPS redundant picture count");
});

test("the level 1b flag from Main cannot also claim High 10 Intra", () => {
	const config = avcC(
		[sps({ width: 96, height: 64, profile: 77, level: 11, constraints: 0x10 })],
		[cavlcPps],
	);
	config[2] = 0x10;
	expect(() => checkAvcConfig(config, 96, 64, true)).toThrow(
		"avcC compatibility flags differ from an SPS",
	);
	config[2] = 0;
	expect(() => checkAvcConfig(config, 96, 64, true)).not.toThrow();
});

test("the avcC aggregate level covers every SPS, with Level 1b ordered by capability", () => {
	const size = { width: 96, height: 64 };
	const config = avcC([sps({ ...size, level: 30 }), sps({ ...size, id: 1, level: 41 })]);
	expect(() => checkAvcConfig(config, 96, 64, true)).toThrow(
		"avcC level is lower than an SPS level",
	);
	expect(() => checkAvcConfig(config, 96, 64)).not.toThrow(); // Gallery Save profile
	config[3] = 41;
	expect(() => checkAvcConfig(config, 96, 64, true)).not.toThrow();
	const level1b = avcC([sps({ ...size, level: 9 })]);
	level1b[3] = 10;
	expect(() => checkAvcConfig(level1b, 96, 64, true)).toThrow(
		"avcC level is lower than an SPS level",
	);
	level1b[3] = 11;
	expect(() => checkAvcConfig(level1b, 96, 64, true)).not.toThrow();
});

test("avcC may advertise only compatibility flags common to all SPSs", () => {
	const size = { width: 96, height: 64 };
	const config = avcC([
		sps({ ...size, constraints: 0x0c }),
		sps({ ...size, id: 1, constraints: 0x08 }),
	]);
	config[2] = 0x0c;
	expect(() => checkAvcConfig(config, 96, 64, true)).toThrow(
		"avcC compatibility flags differ from an SPS",
	);
	expect(() => checkAvcConfig(config, 96, 64)).not.toThrow(); // Gallery Save profile
	for (const flags of [0x08, 0]) {
		config[2] = flags;
		expect(() => checkAvcConfig(config, 96, 64, true)).not.toThrow();
	}
});

test("accepts a short CABAC slice whose initial decoder read includes the stop bit", () => {
	// FFmpeg 9.1: -f lavfi -i color=black:size=854x480:rate=24 -t 4 -an
	// -c:v libx264 -threads 2 -pix_fmt yuv420p -crf 35 -x264-params slice-max-mbs=4:level=6.2
	// The configuration and sample four's first slice are copied from the decoded clip.
	const config = Buffer.from(
		"0164003effe1001b6764003eacd940d83de6f011000003000100000300300f0804196001000668ebe094b22cfdf8f800",
		"hex",
	);
	const slice = Buffer.from("019e617442bf9d80", "hex");
	expect(readSlice(slice, checkAvcConfig(config, 854, 480, true))).toMatchObject({
		firstMacroblock: 0,
	});
});

test("the fixture declares 8-bit 4:2:0 High profile video and AAC-LC 48 kHz mono", () => {
	expect(() => checkAvcConfig(fixtureAvcC, 96, 64)).not.toThrow();
	expect(checkAacConfig(fixtureEsds)).toEqual({
		sampleRate: 48000,
		channels: 1,
		frameLength: 1024,
		plain: true,
	});
	expect(checkAacConfig(esds({ asc: asc(2, 3, 2) }))).toEqual({
		sampleRate: 48000,
		channels: 2,
		frameLength: 1024,
		plain: true,
	});
	// GASpecificConfig's frameLengthFlag selects 960-sample frames.
	expect(checkAacConfig(esds({ asc: asc(2, 3, 2, 0, true) }))).toMatchObject({
		frameLength: 960,
	});
});

test("SPS reading crops 1080p, skips scaling lists and survives emulation prevention", () => {
	const full = sps({ width: 1920, height: 1088, crop: [0, 0, 0, 4] });
	expect(readSps(full)).toMatchObject({ width: 1920, height: 1080 });
	expect(readSps(sps({ width: 1280, height: 720, scaling: true }))).toMatchObject({
		width: 1280,
		height: 720,
	});
	expect(readSps(sps({ profile: 66, width: 640, height: 352 }))).toMatchObject({ profile: 66 });
	expect(() => checkAvcConfig(avcC([full]), 1920, 1080)).not.toThrow();
});

test("each SPS must be Baseline, Main or High, 4:2:0, 8-bit and match the sample entry", () => {
	refuses(() =>
		checkAvcConfig(avcC([sps({ profile: 244, chroma: 3, width: 64, height: 64 })]), 64, 64),
	);
	refuses(() => checkAvcConfig(avcC([sps({ chroma: 3, width: 64, height: 64 })]), 64, 64));
	refuses(() =>
		checkAvcConfig(avcC([sps({ profile: 110, depth: 10, width: 64, height: 64 })]), 64, 64),
	);
	refuses(() => checkAvcConfig(avcC([sps({ depth: 10, width: 64, height: 64 })]), 64, 64));
	refuses(() =>
		checkAvcConfig(avcC([sps({ width: 2520, height: 1080, crop: [0, 0, 0, 0] })]), 1920, 1080),
	);
	refuses(() =>
		checkAvcConfig(
			avcC([sps({ width: 64, height: 64 }), sps({ depth: 10, width: 64, height: 64 })]),
			64,
			64,
		),
	);
	refuses(() => checkAvcConfig(avcC([sps({ width: 64, height: 64 })], []), 64, 64));
	refuses(() => checkAvcConfig(avcC([]), 64, 64));
	refuses(() => readSps(Buffer.concat([Buffer.from([0x67]), Buffer.alloc(1100, 0xff)])));
	refuses(() => checkAvcConfig(fixtureAvcC.subarray(0, 20), 96, 64));
});

// Structural mutations only. The samples still encode the fixture's original picture.
function preview(
	width: number,
	height: number,
	sequences: Sps[],
	profile: VideoProfile = happyWanPreviewTrial,
) {
	const entry = declareAvcSize(h264Aac(), width, height);
	const bytes = rewrite(entry, "moov/trak/mdia/minf/stbl/stsd/avc1/avcC", () =>
		avcC(sequences.map(sps)),
	);
	const [mdat] = locate(bytes, "mdat");
	return parseMovie(
		topLevelBox(bytes, "ftyp"),
		topLevelBox(bytes, "moov"),
		[{ start: mdat.start + mdat.header, end: mdat.start + mdat.size }],
		profile,
	).info;
}

test("wide preview bounds both displayed edges and area independently of the coded size", () => {
	const portrait: Sps = { width: 960, height: 2208, crop: [0, 7, 0, 1] };
	expect(preview(946, 2206, [portrait])).toMatchObject({ width: 946, height: 2206 });
	// Check the sample entry one pixel over each edge, before comparing it to the SPS.
	for (const [width, height] of [
		[2207, 900],
		[900, 2207],
	])
		expect(() => preview(width, height, [{ width, height }])).toThrow("picture size");
	// The nearest even-sided frame over 2,088,960 pixels (+8) fits the coded budget.
	const over: Sps = { width: 2048, height: 1024, crop: [0, 2, 0, 1] };
	expect(() => preview(2044, 1022, [over])).toThrow("picture size");
});

test("wide preview checks progressive coding and hidden padding on every SPS", () => {
	const first = { width: 1440, height: 1440 };
	const second = { ...first, id: 1 };
	expect(preview(1440, 1440, [first, second])).toMatchObject(first);
	// 91 × 91 macroblocks is one over the 138 × 60 coded budget.
	const over: Sps = { ...second, width: 1456, height: 1456, crop: [4, 4, 4, 4] };
	for (const [last, reason] of [
		[over, "SPS coded picture size"],
		[{ ...second, fields: true }, "progressive"],
		[{ ...second, crop: [0, 1, 0, 0] }, "SPS size differs"],
		[{ ...second, depth: 10 }, "bit depth"],
		[{ ...second, vui: { transfer: 16 } }, "HDR"],
	] satisfies [Sps, string][]) {
		expect(() => preview(1440, 1440, [first, last])).toThrow(reason);
	}
	// One extra column or row, while both coded areas still fit.
	const wide: Sps = { width: 2224, height: 944, crop: [0, 9, 0, 0] };
	const tall: Sps = { width: 944, height: 2224, crop: [0, 0, 0, 9] };
	expect(() => preview(2206, 944, [wide])).toThrow("SPS coded picture size");
	expect(() => preview(944, 2206, [tall])).toThrow("SPS coded picture size");
	// The offline coding restrictions must not change existing Save decisions.
	for (const last of [over, { ...second, fields: true }])
		expect(preview(1440, 1440, [first, last], saveProfile(45))).toMatchObject(first);
});

test("Seedance Pro accepts unlisted frames inside both limits and rejects oversized displays", () => {
	const profile = seedanceProPreviewTrial;
	const padded: Sps = { width: 2048, height: 1008, crop: [0, 0, 0, 4] };
	expect(preview(2048, 1000, [padded], profile)).toMatchObject({ width: 2048, height: 1000 });
	expect(() => preview(2048, 1000, [padded], saveProfile(10))).toThrow("picture size");

	for (const [width, height] of [
		[2177, 928],
		[928, 2177],
		[1423, 1468], // Nearest sample entry over the area cap (+4 pixels).
		[2044, 1022], // Nearest even-sided display over the area cap (+8 pixels).
	])
		expect(() => preview(width, height, [{ width, height }], profile)).toThrow(
			"Unsupported video: picture size.",
		);
});

test("Seedance Pro checks every SPS against the progressive coded limits before cropping", () => {
	const profile = seedanceProPreviewTrial;
	const first = { width: 1680, height: 1216 };
	const second = { ...first, id: 1 };
	// 106 × 77 is the nearest grid over 8,160 macroblocks within 136 per edge (+2).
	const padded: Sps = { ...second, width: 1696, height: 1232, crop: [4, 4, 4, 4] };
	expect(preview(1680, 1216, [first, padded], happyWanPreviewTrial)).toMatchObject(first);
	for (const [last, reason] of [
		[padded, "SPS coded picture size"],
		[{ ...second, fields: true }, "progressive"],
		[{ ...second, crop: [0, 1, 0, 0] }, "SPS size differs"],
	] satisfies [Sps, string][])
		expect(() => preview(1680, 1216, [first, last], profile)).toThrow(reason);

	// One hidden column or row, while both coded areas still fit.
	const wide: Sps = { width: 2192, height: 928, crop: [0, 8, 0, 0] };
	const tall: Sps = { width: 928, height: 2192, crop: [0, 0, 0, 8] };
	expect(() => preview(2176, 928, [wide], profile)).toThrow("SPS coded picture size");
	expect(() => preview(928, 2176, [tall], profile)).toThrow("SPS coded picture size");
});

test("an SPS colour description refuses what colr refuses", () => {
	const config = (vui: Sps["vui"]) => avcC([sps({ width: 64, height: 64, vui })]);
	expect(() => checkAvcConfig(config({}), 64, 64)).not.toThrow();
	expect(() => checkAvcConfig(config({ transfer: 1 }), 64, 64)).not.toThrow();
	for (const transfer of [16, 18]) refuses(() => checkAvcConfig(config({ transfer }), 64, 64));
});

test("esds must declare AAC-LC at a sample rate up to 48 kHz with one or two channels", () => {
	refuses(() => checkAacConfig(esds({ oti: 0x6b })));
	refuses(() => checkAacConfig(esds({ asc: asc(5, 3, 2) })));
	refuses(() => checkAacConfig(esds({ asc: asc(2, 15, 2, 0) })));
	refuses(() => checkAacConfig(esds({ asc: asc(2, 0, 2) })));
	refuses(() => checkAacConfig(esds({ asc: asc(2, 3, 6) })));
	refuses(() => checkAacConfig(fixtureEsds.subarray(0, 20)));
});

/** AAC-LC 48 kHz stereo from bit strings: GASpecificConfig's flags, then what follows them. */
function lc(tail: string, gaSpecific = "000") {
	const bits = `00010 0011 0010 ${gaSpecific} ${tail}`.replaceAll(" ", "");
	const padded = bits.padEnd(Math.ceil(bits.length / 8) * 8, "0");
	const bytes = padded.match(/.{8}/g) ?? [];
	return checkAacConfig(esds({ asc: bytes.map((byte) => Number.parseInt(byte, 2)) }));
}
// The backward-compatible sync extension (14496-3 §1.6.2.1): 0x2b7, extension object type 5 (SBR).
const sbrExtension = "01010110111 00101";

test("plain AAC-LC has no sync extension or one that declares SBR absent", () => {
	expect(lc("")).toMatchObject({ plain: true });
	expect(lc(`${sbrExtension} 0`)).toMatchObject({ plain: true });
	// dependsOnCoreCoder with a 14-bit coreCoderDelay before the extension.
	const coreCoder = `0 1 ${"0".repeat(14)} 0`;
	expect(lc(`${sbrExtension} 0`, coreCoder)).toMatchObject({ plain: true });
	expect(lc(`${sbrExtension} 1 0011`, coreCoder)).toMatchObject({ plain: false });
	// SBR present, alone and with PS (sync extension 0x548).
	expect(lc(`${sbrExtension} 1 0011`)).toMatchObject({ sampleRate: 48000, plain: false });
	expect(lc(`${sbrExtension} 1 0011 10101001000 1`)).toMatchObject({ plain: false });
	// Another extension object type, or 16 trailing bits that are not a sync extension.
	expect(lc("01010110111 10110 0")).toMatchObject({ plain: false });
	expect(lc("0".repeat(16))).toMatchObject({ plain: false });
	// After an SBR-absent declaration only zero padding may follow: PS (0x548) is signalled
	// only after SBR present, so a later PS declaration contradicts it.
	expect(lc(`${sbrExtension} 0 10101001000 1`)).toMatchObject({ plain: false });
	expect(lc(`${sbrExtension} 0 0000000`)).toMatchObject({ plain: true });
	// AAC-LC must carry extensionFlag = 0 (14496-3 GASpecificConfig semantics).
	expect(lc("", "0 0 1 0")).toMatchObject({ plain: false });
	expect(lc("", "0 0 1 1")).toMatchObject({ plain: false });
});

test("the recorded H3 Max and Seedance audio declares SBR absent", () => {
	for (const name of ["h3-max", "seedance"] as const) {
		const config = payload(recordedMovie(name), "moov/trak#1/mdia/minf/stbl/stsd/mp4a/esds");
		// AAC-LC 32 kHz stereo, then 0x2b7, object type 5 and sbrPresentFlag 0.
		expect(config.includes(Buffer.from("0580808005129056e500", "hex")), name).toBe(true);
		expect(checkAacConfig(config), name).toEqual({
			sampleRate: 32000,
			channels: 2,
			frameLength: 1024,
			plain: true,
		});
	}
});
