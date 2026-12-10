import { bitReader } from "./bits";
import { check } from "./errors";
import { fields } from "./mp4-boxes";

// H.264 decoder configuration (ISO/IEC 14496-15 avcC, ITU-T H.264 §7.3.2.1.1).
// Save reads picture and colour facts. Upload preparation also checks retained syntax.

const spsByteLimit = 1024;
const profiles = new Set([66, 77, 100]); // Baseline, Main, High
// Profiles whose SPS carries chroma format, bit depth and scaling matrices.
const extended = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);
type Reader = ReturnType<typeof bitReader>;

/** Refuse an HDR or unknown transfer characteristic (ITU-T H.273), from `colr` or the SPS VUI. */
export function checkTransfer(transfer: number) {
	check([1, 2, 4, 5, 6, 13].includes(transfer), "HDR or unknown transfer");
}

/** Start codes cannot occur in an EBSP. VCL can end in an escaped CABAC zero word. */
export function checkEbsp(nal: Buffer, vcl = false) {
	let zeros = 0;
	for (let i = 1; i < nal.length; i++) {
		const byte = nal[i];
		if (zeros === 2) {
			check(byte >= 3, "missing NAL emulation prevention");
			if (byte === 3)
				check(i + 1 === nal.length ? vcl : nal[i + 1] <= 3, "invalid NAL emulation prevention");
		}
		zeros = byte === 0 ? zeros + 1 : 0;
	}
}

/** Remove emulation-prevention bytes (0x000003) from a NAL unit payload. */
function rbsp(payload: Buffer) {
	const out = new Uint8Array(payload.length);
	let length = 0;
	let zeros = 0;
	for (const byte of payload) {
		if (zeros >= 2 && byte === 3) {
			zeros = 0;
			continue;
		}
		zeros = byte === 0 ? zeros + 1 : 0;
		out[length++] = byte;
	}
	return out.subarray(0, length);
}

function skipScalingLists(read: Reader, count: number, strict = true) {
	for (let i = 0; i < count; i++) {
		if (read.bit()) skipScalingList(read, i < 6 ? 16 : 64, strict);
	}
}

function skipScalingList(read: Reader, size: number, strict: boolean) {
	let last = 8;
	let next = 8;
	for (let j = 0; j < size; j++) {
		if (next !== 0) {
			const delta = read.se();
			if (strict) check(delta >= -128 && delta <= 127, "H.264 scaling list delta");
			next = (last + delta + 256) % 256;
		}
		if (next !== 0) last = next;
	}
}

function trailingBits(read: Reader, name: string) {
	const left = read.remaining();
	check(left > 0 && left <= 8 && read.bits(left) === 2 ** (left - 1), name);
}

// H.264 §E.1.2. The SEI messages read the schedule count and the delay widths.
function readHrd(read: Reader) {
	const count = read.ue() + 1;
	check(count <= 32, "HRD schedule count");
	read.bits(8); // bit_rate_scale, cpb_size_scale
	for (let i = 0; i < count; i++) {
		read.ue(); // bit_rate_value_minus1
		read.ue(); // cpb_size_value_minus1
		read.bit(); // cbr_flag
	}
	return {
		count,
		initialDelayBits: read.bits(5) + 1,
		removalDelayBits: read.bits(5) + 1,
		outputDelayBits: read.bits(5) + 1,
		timeOffsetBits: read.bits(5),
	};
}

function readVui(read: Reader, strict: boolean) {
	if (read.bit() && read.bits(8) === 255) read.bits(32); // aspect_ratio_idc, SAR
	if (read.bit()) read.bit(); // overscan_appropriate_flag
	if (read.bit()) {
		read.bits(4); // video_format, video_full_range_flag
		if (read.bit()) {
			read.bits(8); // colour_primaries
			checkTransfer(read.bits(8));
			read.bits(8); // matrix_coefficients
		}
	}
	if (!strict) return;
	if (read.bit()) {
		read.ue(); // chroma_sample_loc_type_top_field
		read.ue(); // chroma_sample_loc_type_bottom_field
	}
	if (read.bit()) {
		const tick = read.bits(32);
		const scale = read.bits(32);
		check(tick && scale, "VUI timing");
		read.bit(); // fixed_frame_rate_flag
	}
	const nalHrd = read.bit() ? readHrd(read) : undefined;
	const vclHrd = read.bit() ? readHrd(read) : undefined;
	if (nalHrd || vclHrd) read.bit(); // low_delay_hrd_flag
	const pictureStructure = Boolean(read.bit());
	if (read.bit()) {
		read.bit(); // motion_vectors_over_pic_boundaries_flag
		for (let i = 0; i < 6; i++) read.ue(); // bitstream restriction values
	}
	return { nalHrd, vclHrd, pictureStructure };
}

/** The cropped picture size of one SPS NAL unit, refusing anything outside the profile. */
export function readSps(nal: Buffer, fixedReasons = false) {
	check(nal.length >= 4 && nal.length <= spsByteLimit, "SPS size");
	check((nal[0] & 0x9f) === 7, "SPS NAL header");
	if (fixedReasons) checkEbsp(nal);
	const read = bitReader(rbsp(nal.subarray(1)), "SPS");
	const profile = read.bits(8);
	const constraints = read.bits(8);
	if (fixedReasons) check(!(constraints & 3), "SPS reserved bits");
	read.bits(8); // level_idc
	check(
		profiles.has(profile),
		fixedReasons ? "unsupported H.264 profile" : `H.264 profile ${profile}`,
	);
	const id = read.ue();
	check(id <= 31, "SPS id");
	let chroma = 1;
	if (extended.has(profile)) {
		chroma = read.ue();
		check(chroma === 1, "chroma format other than 4:2:0");
		check(read.ue() === 0 && read.ue() === 0, "bit depth other than 8");
		read.bit(); // qpprime_y_zero_transform_bypass_flag
		if (read.bit()) skipScalingLists(read, 8, fixedReasons);
	}
	const frameNumberBits = read.ue() + 4;
	check(frameNumberBits <= 16, "frame number size");
	const order = read.ue();
	check(order <= 2, "picture order count type");
	if (order === 0) check(read.ue() <= 12, "picture order count size");
	if (order === 1) {
		read.bit();
		read.se();
		read.se();
		const cycle = read.ue();
		check(cycle <= 255, "picture order count cycle");
		for (let i = 0; i < cycle; i++) read.se();
	}
	read.ue(); // max_num_ref_frames
	read.bit(); // gaps_in_frame_num_value_allowed_flag
	const widthMbs = read.ue() + 1;
	const heightUnits = read.ue() + 1;
	const frames = read.bit();
	if (!frames) read.bit(); // mb_adaptive_frame_field_flag
	read.bit(); // direct_8x8_inference_flag
	let [left, right, top, bottom] = [0, 0, 0, 0];
	if (read.bit()) [left, right, top, bottom] = [read.ue(), read.ue(), read.ue(), read.ue()];
	// 4:2:0 crops in units of two luma samples, doubled vertically for field coding.
	const width = widthMbs * 16 - 2 * (left + right);
	const height = (2 - frames) * heightUnits * 16 - 2 * (2 - frames) * (top + bottom);
	check(width > 0 && height > 0, "cropped picture size");
	const vui = read.bit() ? readVui(read, fixedReasons) : undefined;
	if (fixedReasons) trailingBits(read, "SPS trailing bits");
	return { id, profile, constraints, width, height, widthMbs, heightUnits, frameNumberBits, vui };
}

export type SequenceParameters = ReturnType<typeof readSps>;

// Flexible macroblock ordering is a Baseline tool. The largest map can use
// at most one explicit entry per map unit of the coded picture.
function checkSliceGroups(read: Reader, groups: number, sequence: SequenceParameters) {
	check(
		groups <= 8 && sequence.profile === 66 && !(sequence.constraints & 0x40),
		"PPS slice groups",
	);
	const { widthMbs, heightUnits } = sequence;
	const mapUnits = widthMbs * heightUnits;
	switch (read.ue()) {
		case 0:
			for (let i = 0; i < groups; i++) check(read.ue() < mapUnits, "PPS slice group run");
			break;
		case 1:
			break;
		case 2:
			for (let i = 1; i < groups; i++) {
				const topLeft = read.ue();
				const bottomRight = read.ue();
				check(
					topLeft <= bottomRight &&
						bottomRight < mapUnits &&
						topLeft % widthMbs <= bottomRight % widthMbs,
					"PPS slice group rectangle",
				);
			}
			break;
		case 3:
		case 4:
		case 5:
			read.bit(); // slice_group_change_direction_flag
			check(groups === 2 && read.ue() < mapUnits, "PPS changing slice groups");
			return true;
		case 6: {
			const entries = read.ue() + 1;
			const bits = Math.ceil(Math.log2(groups));
			check(entries === mapUnits && entries * bits < read.remaining(), "PPS slice group map");
			for (let i = 0; i < entries; i++) check(read.bits(bits) < groups, "PPS slice group ID");
			break;
		}
		default:
			check(false, "PPS slice group map type");
	}
	return false;
}

/** H.264 §7.3.2.2, for the supported 8-bit 4:2:0 profiles. */
function readPps(nal: Buffer, sequences: ReadonlyMap<number, SequenceParameters>) {
	checkEbsp(nal);
	const bytes = rbsp(nal.subarray(1));
	const read = bitReader(bytes, "PPS");
	const id = read.ue();
	check(id <= 255, "PPS ID");
	const sequence = sequences.get(read.ue());
	check(sequence, "PPS sequence parameter set");
	const cabac = read.bit();
	check(!cabac || sequence.profile !== 66, "Baseline PPS entropy coding");
	read.bit(); // bottom_field_pic_order_in_frame_present_flag
	const groups = read.ue() + 1;
	const changingSliceGroups = groups > 1 && checkSliceGroups(read, groups, sequence);
	check(read.ue() <= 31 && read.ue() <= 31, "PPS reference index count");
	const weighted = read.bit();
	const bipred = read.bits(2);
	check(
		bipred <= 2 && (sequence.profile !== 66 || (!weighted && !bipred)),
		"PPS weighted prediction",
	);
	for (let i = 0; i < 3; i++) {
		const offset = read.se();
		check(i === 2 ? Math.abs(offset) <= 12 : offset >= -26 && offset <= 25, "PPS quantizer offset");
	}
	read.bits(2); // deblocking_filter_control_present_flag, constrained_intra_pred_flag
	check(!read.bit() || sequence.profile === 66, "PPS redundant picture count");
	const last = bytes[bytes.length - 1];
	check(last !== 0, "PPS trailing bits");
	const stopAndPadding = 32 - Math.clz32(last & -last);
	if (read.remaining() > stopAndPadding) {
		check(sequence.profile === 100, "PPS profile extension");
		const transform = read.bit(); // transform_8x8_mode_flag
		if (read.bit()) skipScalingLists(read, 6 + 2 * transform);
		check(Math.abs(read.se()) <= 12, "PPS second chroma quantizer offset");
	}
	check(read.remaining() === stopAndPadding, "PPS trailing bits");
	trailingBits(read, "PPS trailing bits");
	return { sequence, id, changingSliceGroups };
}

export type PictureParameters = ReturnType<typeof readPps>;
export const slicePrefixBytes = 25; // NAL header and up to 24 EBSP bytes.

/** Check every SPS in an avcC record and require at least one SPS and one PPS. */
export function checkAvcConfig(avcC: Buffer, width: number, height: number, strict = false) {
	const read = fields(avcC);
	check(read.u8(0) === 1, "avcC version");
	const lengthBytes = (read.u8(4) & 3) + 1;
	check(lengthBytes !== 3, "NAL length size");
	if (strict)
		check((read.u8(4) & 0xfc) === 0xfc && (read.u8(5) & 0xe0) === 0xe0, "avcC reserved bits");
	let at = 6;
	const sets = (count: number, type: number) => {
		const units: Buffer[] = [];
		for (let i = 0; i < count; i++) {
			const length = read.u16(at);
			const unit = read.bytes(at + 2, length);
			check(length > 0 && (unit[0] & 0x1f) === type, "parameter set NAL type");
			if (strict)
				check(length > 1 && (unit[0] & 0xe0) >= 0x20 && unit[0] < 0x80, "parameter set NAL header");
			units.push(unit);
			at += 2 + length;
		}
		return units;
	};
	const sps = sets(read.u8(5) & 0x1f, 7);
	const pps = sets(read.u8(at++), 8);
	check(sps.length > 0 && pps.length > 0, "missing SPS or PPS");
	const sequences = new Map<number, SequenceParameters>();
	const pictures = new Map<number, PictureParameters>();
	for (const unit of sps) {
		const facts = readSps(unit, strict);
		check(facts.width === width && facts.height === height, "SPS size differs from the track");
		if (strict) {
			check(!sequences.has(facts.id), "duplicate SPS ID");
			sequences.set(facts.id, facts);
		}
	}
	if (strict) {
		for (const unit of pps) {
			const picture = readPps(unit, sequences);
			check(!pictures.has(picture.id), "duplicate PPS ID");
			pictures.set(picture.id, picture);
		}
	}
	if (strict && at !== read.length) {
		check(
			read.u8(1) === 100 &&
				read.length === at + 4 &&
				read.u8(at) === 0xfd &&
				read.u8(at + 1) === 0xf8 &&
				read.u8(at + 2) === 0xf8 &&
				read.u8(at + 3) === 0,
			"avcC extension",
		);
	}
	return { lengthBytes, sps, pps, sequences, pictures };
}

/** Read the profile-independent prefix of a coded slice header (H.264 §7.3.3). */
export function sliceParameters(nal: Buffer, idr: boolean, avc: ReturnType<typeof checkAvcConfig>) {
	// Covers the macroblock address, slice type, PPS ID and frame number with escaping.
	const read = bitReader(rbsp(nal.subarray(1, slicePrefixBytes)), "slice header");
	const firstMacroblock = read.ue();
	const type = read.ue();
	check(type <= 9 && (!idr || type % 5 === 2 || type % 5 === 4), "slice type");
	const picture = avc.pictures.get(read.ue());
	check(picture, "slice parameter set ID");
	const { widthMbs, heightUnits, frameNumberBits } = picture.sequence;
	check(firstMacroblock < 2 * widthMbs * heightUnits, "first slice macroblock");
	read.bits(frameNumberBits);
	return picture;
}
