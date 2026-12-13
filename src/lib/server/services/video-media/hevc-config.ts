import { check } from "./errors";
import { checkHevcSei, hevcNalHeader } from "./hevc-nal";
import { main10Compatibility, readPps, readSps, readVps } from "./hevc-parameter-sets";
import { type C2Colour, c2ColourTuples } from "./hevc-vui";
import { type Box, fields, only } from "./mp4-boxes";
import { checkVisualExtensions } from "./mp4-input-boxes";

const configurationBytes = 16 * 1024;
const parameterSetBytes = 4 * 1024;
const configurationSeiBytes = 2250;

/** ISO/IEC 14496-15 §§8.3.2.1, 8.4.1.1 and the C2 Main 10 Save profile. */
export function checkHevcConfig(extensions: Box[], colour: C2Colour) {
	const colr = fields(only(extensions, "colr"));
	const tuple = c2ColourTuples[colour];
	check(
		colr.length === 11 &&
			colr.latin1(0, 4) === "nclx" &&
			tuple.slice(0, 3).every((value, i) => value === colr.u16(4 + 2 * i)) &&
			colr.u8(10) === tuple[3] * 0x80,
		"HEVC colour in nclx",
	);
	const data = only(extensions, "hvcC").data;
	checkVisualExtensions(extensions);
	const fieldOrder = extensions.find((box) => box.type === "fiel");
	if (fieldOrder) {
		const field = fields(fieldOrder);
		check(field.length === 2 && field.u16(0) === 0x0100, "HEVC progressive field order");
	}
	const pixelAspect = extensions.find((box) => box.type === "pasp");
	if (pixelAspect) {
		const spacing = fields(pixelAspect);
		check(spacing.u32(0) === spacing.u32(4), "HEVC MP4 pixel aspect ratio");
	}
	const read = fields(data);
	check(data.length >= 23 && data.length <= configurationBytes, "HEVC configuration size");
	check(data[0] === 1 && data[1] === 2, "HEVC version 1 Main 10 Main tier configuration");
	check(
		(read.u16(13) & 0xf000) === 0xf000 &&
			(data[15] & 0xfc) === 0xfc &&
			data[16] === 0xfd &&
			data[17] === 0xfa &&
			data[18] === 0xfa &&
			(data[21] & 3) === 3 &&
			data[21] >> 6 !== 3,
		"HEVC configuration flags, chroma, depth or NAL length width",
	);
	const count = data[22];
	check(count === 3 || count === 4, "HEVC configuration array count");
	check(count === 3 || colour === "bt709", "HEVC configuration SEI colour");
	let at = 23;
	const array = (type: number, complete: boolean, limit: number) => {
		check(at + 5 <= data.length, "HEVC configuration array ends early");
		check(
			data[at] === type + (complete ? 0x80 : 0) && read.u16(at + 1) === 1,
			"HEVC configuration array order, completeness or count",
		);
		const length = read.u16(at + 3);
		at += 5;
		check(
			length >= 3 && length <= limit && at + length <= data.length,
			"HEVC configuration NAL size",
		);
		const nal = data.subarray(at, at + length);
		at += length;
		check(hevcNalHeader(nal, 1).type === type, "HEVC configuration NAL type");
		return nal.subarray(2);
	};
	const vps = readVps(array(32, true, parameterSetBytes));
	const sps = readSps(array(33, true, parameterSetBytes), vps, colour);
	const pps = readPps(array(34, true, parameterSetBytes), sps);
	if (count === 4) checkHevcSei(array(39, false, configurationSeiBytes), true, true);
	check(at === data.length, "HEVC surplus configuration bytes");
	const parallel = data[15] & 3;
	const layers = (data[21] >> 3) & 7;
	const nested = (data[21] >> 2) & 1;
	const { ptl } = sps;
	const compatible = read.u32(2);
	const constraints = (BigInt(read.u32(6)) << 16n) | BigInt(read.u16(10));
	const allowedConstraints = BigInt(ptl.constraints) & BigInt(vps.ptl.constraints);
	check(
		(compatible === 0 || compatible === main10Compatibility) &&
			(constraints & ~allowedConstraints) === 0n &&
			constraints >> 46n === 2n &&
			(data[12] === 120 || data[12] === 123) &&
			data[12] >= vps.ptl.level &&
			(layers === 0 || layers === sps.sublayers) &&
			(!nested || sps.nested) &&
			(read.u16(13) & 0xfff) <= sps.segmentation &&
			(parallel === 0 || parallel === (pps.wavefront ? 3 : 1)),
		"HEVC configuration disagrees with parameter sets",
	);
	return { sps, pps, colour };
}

export type Hevc = ReturnType<typeof checkHevcConfig>;
