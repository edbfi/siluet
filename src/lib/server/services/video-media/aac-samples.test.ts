import { expect, test } from "bun:test";
import {
	h264Aac,
	locate,
	payload,
	topLevelBox,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { checkAacConfig } from "./aac";
import { scanAacSample } from "./aac-samples";
import { UnsupportedVideoError } from "./errors";
import { saveProfile } from "./limits";
import { parseMovie } from "./mp4";

const mono = { sampleRate: 48000, channels: 1, frameLength: 1024, plain: true };
const stereo = { ...mono, channels: 2 };

function packed(...fields: string[]) {
	const bits = fields.join("").replaceAll(" ", "");
	const bytes = Buffer.alloc(Math.ceil(bits.length / 8));
	for (let i = 0; i < bits.length; i++) {
		if (bits[i] === "1") bytes[i >> 3] |= 1 << (7 - (i & 7));
	}
	return bytes;
}

const end = "111";
const gain = "01100100";
const long = "0 00 0 000000 0";
const silent = `${gain} ${long} 000`;
const sce = `000 0000 ${silent}`;
const cpe = `001 0000 0 ${silent} ${silent}`;
const emptyFill = "110 0000";

function admit(original: Buffer, config = mono, cleaned = original) {
	const copy: Buffer = Buffer.from(original);
	scanAacSample(copy, config, false);
	expect(copy).toEqual(original);
	scanAacSample(copy, config, true);
	expect(copy).toEqual(cleaned);
	scanAacSample(copy, config, true);
	expect(copy).toEqual(cleaned);
}

function refuse(original: Buffer, config = mono) {
	for (const clean of [false, true]) {
		const copy: Buffer = Buffer.from(original);
		expect(() => scanAacSample(copy, config, clean)).toThrow(UnsupportedVideoError);
		expect(copy).toEqual(original);
	}
}

test("requires exactly one matching AAC-LC channel element and the aligned end", () => {
	admit(packed(sce, end));
	admit(packed(cpe, end), stereo);
	refuse(packed(sce, end), { ...mono, plain: false });
	refuse(packed(sce, end), stereo);
	refuse(packed(cpe, end));
	refuse(packed(sce, sce, end));
	refuse(packed(cpe, cpe, end), stereo);
	refuse(packed(emptyFill, end));
	refuse(packed(sce));
	refuse(packed(emptyFill, sce, end, "1"));
	refuse(packed(sce, end, "00000000"));
});

test("refuses CCE, LFE, DSE and PCE, including after arbitrary fill", () => {
	for (const id of ["010", "011", "100", "101"]) {
		refuse(packed("110 0001 0000 1111", id, sce, end));
	}
	refuse(packed("011 0000", silent, end)); // LFE has the same body as SCE
	refuse(packed(sce, "100 0000 0 00000001 10101010", end));
});

test("keeps empty FIL and strict EXT_FILL_DATA and clears just the unaligned EXT_FILL bits", () => {
	const strict = "110 0011 0001 0000 10100101 10100101";
	const before = "110 0001 0000";
	const after = "110 0010 0000";
	admit(
		packed(emptyFill, before, "1111", sce, strict, after, "101001011111", end),
		mono,
		packed(emptyFill, before, "0000", sce, strict, after, "000000000000", end),
	);
	admit(packed(sce, "110 0001 0001 0000", end));
});

test("escaped FIL byte count is 14 plus the escape field", () => {
	for (const extra of [0, 1, 255]) {
		const prefix = `110 1111 ${extra.toString(2).padStart(8, "0")} 0000`;
		const count = (14 + extra) * 8 - 4;
		admit(
			packed(prefix, "1".repeat(count), sce, end),
			mono,
			packed(prefix, "0".repeat(count), sce, end),
		);
	}
});

test("refuses every other extension type, bad fill nibble, bad pattern and short FIL", () => {
	for (let type = 2; type < 16; type++) {
		refuse(packed(sce, "110 0001", type.toString(2).padStart(4, "0"), "0000", end));
	}
	refuse(packed(sce, "110 0001 0001 0001", end));
	refuse(packed(sce, "110 0011 0001 0000 10100101 10100100", end));
	refuse(packed(sce, "110 1110 0000 0000", end));
	refuse(packed(sce, "110 1111"));
});

test("counts FIL and alignment against the 6,144-bit mono input buffer", () => {
	admit(packed(sce, emptyFill.repeat(873), end));
	refuse(packed(sce, emptyFill.repeat(874), end));
	admit(packed(cpe, emptyFill.repeat(874), end), stereo);
});

const oneBand = "0 00 0 000001 0";
const single = `000 0000${gain}`;
const pair = "001 0000 1";

test("walks escaped section lengths for long and grouped short windows", () => {
	admit(packed(single, "0 11 1 011111 0", "0000 11111 00000", "000", end));
	admit(packed(single, "0 10 1 1110 1111111", "0000 111 111 000", "000", end));
});

test("walks pulse positions and TNS filters before gain_control_data_present", () => {
	const pulses = "1 01 000000 00000 0001 00010 0100";
	const tns = "1 10 1 000001 00000 001100 00010 1 1 010 101";
	const channel = `${single} ${oneBand} 0000 00001`;
	admit(packed(channel, pulses, tns, "0", end));
	refuse(packed(channel, pulses, tns, "1", end));
	refuse(packed(single, long, "001 00", end)); // present with max_band = 0
	refuse(packed(single, long, "1 00 111111 00000 0001", "00", end));
	refuse(
		packed(single, long, "1 11 110000 11111 0001 11111 0001 11111 0001 11111 0001", "00", end),
	);
	refuse(packed(single, "0 10 0 0000 1111111", pulses, "00", end));
	refuse(packed(single, long, "0 1 01 1 000111 01101 1 0", "0000".repeat(13), "0", end));
});

test("preserves FIL-like TNS coefficients and cleans the following real FIL", () => {
	const coefficients = "110 0001 0000 1111 1";
	const tns = "1 01 1 000001 00100 0 0";
	const channel = `${single} ${long} 0 ${tns} ${coefficients} 0`;
	admit(
		packed(channel, "110 0001 0000 1111", end),
		mono,
		packed(channel, "110 0001 0000 0000", end),
	);
});

test("refuses reserved and out-of-range channel stream fields", () => {
	refuse(packed(single, "1 00 0 000000 0", "000", end));
	refuse(packed(single, "0 00 0 000000 1", "000", end));
	refuse(packed(pair, long, "11", gain, "000", gain, "000", end), stereo);
	refuse(packed(single, "0 00 0 110010 0", "0000 11111 10011", "000", end));
	for (const section of ["0000 00000", "0000 00010", "1100 00001", "1110 00001 0"]) {
		refuse(packed(single, oneBand, section, "000", end));
	}
});

test("uses a single noise PCM value across groups and reads TNS in all eight windows", () => {
	const grouped = "0 10 0 0001 1101111"; // 3 and 5 short windows
	const noise = "1101 001";
	const tns = "1 0 0 0 0 0 0 0 1 0 0001 001 1 1 01";
	admit(packed(single, grouped, noise, noise, "100000000 0", "0", tns, "0", end));
});

test("consumes grouped spectral tuples, a common stereo mask and right-only intensity bands", () => {
	const grouped = "0 10 0 0001 1101111";
	const shared = `${pair} ${grouped} 01 10`;
	// Book 1 has one zero tuple per four lines. Both groups have one scalefactor.
	const left = `${gain} 0001 001 0001 001 0 0 000 000 00000`;
	const right = `${gain} 1111 001 1110 001 0 0 000`;
	admit(packed(shared, left, right, end), { ...stereo, frameLength: 960 });
	admit(packed(pair, grouped, "10", left, right, end), stereo);
	refuse(packed(shared, right, left, end), stereo);
	refuse(packed("001 0000 0", silent, gain, grouped, "1111 001 1110 001 0 0 000", end), stereo);
});

test("checks differential scalefactor range without mixing in noise deltas", () => {
	// Table 4.A.1, +1 is 1010. The book 1 all-zero tuple is 0.
	const band = `${oneBand} 0001 00001 1010 000 0`;
	admit(packed("000 0000 11111110", band, end));
	refuse(packed("000 0000 11111111", band, end));
	admit(
		packed(
			"000 0000 11111111",
			"0 00 0 000011 0",
			"1101 00010 0001 00001",
			"100000000 1010 0 000 0",
			end,
		),
	);
});

test("walks every committed access unit and clears only the first FIL's Lavc bits", () => {
	const source = h264Aac();
	const [media] = locate(source, "mdat");
	const { tracks } = parseMovie(
		topLevelBox(source, "ftyp"),
		topLevelBox(source, "moov"),
		[{ start: media.start + media.header, end: media.start + media.size }],
		saveProfile(null),
	);
	const audio = tracks[1];
	const config = checkAacConfig(payload(source, "moov/trak#1/mdia/minf/stbl/stsd/mp4a/esds"));
	expect(config).toEqual(mono);
	expect(audio.samples).toBe(95);
	for (const { start, firstSample, count } of audio.chunks) {
		let offset = start;
		for (let i = firstSample; i < firstSample + count; i++) {
			const sample = source.subarray(offset, offset + audio.sampleSizes[i]);
			const expected = Buffer.from(sample);
			if (i === 0) {
				expect(sample.readUInt16BE()).toBe(0xdc00);
				expect(sample.toString("ascii", 2, 14)).toBe("Lavc63.1.102");
				// The zero-based payload interval is [11, 119).
				expected[1] &= 0xe0;
				expected.fill(0, 2, 14);
				expected[14] &= 1;
				refuse(sample.subarray(0, -1), config);
				const misaligned = Buffer.from(sample);
				misaligned[misaligned.length - 1] |= 1;
				refuse(misaligned, config);
			}
			admit(sample, config, expected);
			offset += sample.length;
		}
	}
});
