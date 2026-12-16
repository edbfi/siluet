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
export function rbsp(payload: Buffer) {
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

function readVui(read: Reader, strict: boolean, high10Intra: boolean, maxReferences: number) {
	const idc = read.bit() ? read.bits(8) : 0;
	const aspect = {
		idc,
		extended: idc === 255 ? ([read.bits(16), read.bits(16)] as const) : undefined,
	};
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
	let fixedFrameRate = false;
	if (read.bit()) {
		const tick = read.bits(32);
		const scale = read.bits(32);
		check(tick && scale, "VUI timing");
		fixedFrameRate = Boolean(read.bit());
	}
	const nalHrd = read.bit() ? readHrd(read) : undefined;
	const vclHrd = read.bit() ? readHrd(read) : undefined;
	// H.264 §E.2.2 requires these widths to agree when both HRDs are signalled.
	if (nalHrd && vclHrd)
		check(
			nalHrd.initialDelayBits === vclHrd.initialDelayBits &&
				nalHrd.removalDelayBits === vclHrd.removalDelayBits &&
				nalHrd.outputDelayBits === vclHrd.outputDelayBits &&
				nalHrd.timeOffsetBits === vclHrd.timeOffsetBits,
			"NAL and VCL HRD delay widths differ",
		);
	if (nalHrd || vclHrd) read.bit(); // low_delay_hrd_flag
	const pictureStructure = Boolean(read.bit());
	if (read.bit()) {
		read.bit(); // motion_vectors_over_pic_boundaries_flag
		for (let i = 0; i < 4; i++) read.ue(); // byte and bit denominators, motion vector limits
		const maxReorderFrames = read.ue();
		const maxDecodedFrameBuffering = read.ue();
		check(
			!high10Intra || (!maxReorderFrames && !maxDecodedFrameBuffering),
			"High 10 Intra SPS buffering",
		);
		// H.264 §E.2.1, bounds on explicitly signalled bitstream restrictions.
		check(
			maxReorderFrames <= maxDecodedFrameBuffering,
			"VUI reorder frames exceed decoded frame buffering",
		);
		check(
			maxDecodedFrameBuffering >= maxReferences,
			"VUI decoded frame buffering below SPS references",
		);
	}
	return { aspect, nalHrd, vclHrd, pictureStructure, fixedFrameRate };
}

// H.264 §7.4.2.1.1 uses profile-dependent meanings for the constraint byte.
function checkConstraintFlags(profile: number, flags: number, level: number, reason: string) {
	if (profile === 100) check(!(flags & 0xe0), reason); // constraint_set0 through 2
	if (profile === 66) check(!(flags & 0x0c), reason); // constraint_set4 and 5
	if (profile !== 100 && level !== 11) check(!(flags & 0x10), reason); // constraint_set3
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
	const level = read.bits(8);
	check(
		profiles.has(profile),
		fixedReasons ? "unsupported H.264 profile" : `H.264 profile ${profile}`,
	);
	if (fixedReasons)
		checkConstraintFlags(profile, constraints, level, "SPS profile constraint flags");
	const baseline = profile === 66 || (constraints & 0x80) !== 0;
	// H.264 §7.4.2.1.1: for High, constraint_set3_flag signals High 10 Intra.
	const high10Intra = profile === 100 && (constraints & 0x10) !== 0;
	const id = read.ue();
	check(id <= 31, "SPS id");
	let chroma = 1;
	if (extended.has(profile)) {
		chroma = read.ue();
		check(chroma === 1, "chroma format other than 4:2:0");
		check(read.ue() === 0 && read.ue() === 0, "bit depth other than 8");
		const transformBypass = read.bit(); // qpprime_y_zero_transform_bypass_flag
		// Annex A.2.4 applies to all supported SPSs with profile_idc 100.
		if (fixedReasons)
			check(
				!transformBypass,
				high10Intra ? "High 10 Intra SPS transform bypass" : "High SPS transform bypass",
			);
		if (read.bit()) skipScalingLists(read, 8, fixedReasons);
	}
	const frameNumberBits = read.ue() + 4;
	check(frameNumberBits <= 16, "frame number size");
	const order = read.ue();
	check(order <= 2, "picture order count type");
	const orderBits = order === 0 ? read.ue() + 4 : 0;
	check(orderBits <= 16, "picture order count size");
	let deltaOrderAlwaysZero = false;
	let topToBottomOrderOffset = 0;
	if (order === 1) {
		deltaOrderAlwaysZero = Boolean(read.bit());
		read.se(); // offset_for_non_ref_pic
		topToBottomOrderOffset = read.se();
		const cycle = read.ue();
		check(cycle <= 255, "picture order count cycle");
		for (let i = 0; i < cycle; i++) read.se();
	}
	const maxReferences = read.ue();
	if (fixedReasons) {
		check(maxReferences <= 16, "SPS reference frame count");
		check(!high10Intra || maxReferences === 0, "High 10 Intra SPS reference frame count");
	}
	read.bit(); // gaps_in_frame_num_value_allowed_flag
	const widthMbs = read.ue() + 1;
	const heightUnits = read.ue() + 1;
	const frames = read.bit(); // frame_mbs_only_flag
	const mbaff = !frames && Boolean(read.bit());
	if (fixedReasons) {
		check(frames || !(baseline || constraints & 0x08), "SPS profile requires frame-only coding");
		check(widthMbs * heightUnits * (2 - frames) <= 139_264, "SPS coded picture size");
	}
	const direct8x8 = read.bit(); // direct_8x8_inference_flag
	if (fixedReasons) check(frames || direct8x8, "SPS field coding requires direct 8x8 inference");
	if (fixedReasons && constraints & 0x20) check(direct8x8, "Extended SPS direct 8x8 inference");
	let [left, right, top, bottom] = [0, 0, 0, 0];
	if (read.bit()) [left, right, top, bottom] = [read.ue(), read.ue(), read.ue(), read.ue()];
	// 4:2:0 crops in units of two luma samples, doubled vertically for field coding.
	const width = widthMbs * 16 - 2 * (left + right);
	const height = (2 - frames) * heightUnits * 16 - 2 * (2 - frames) * (top + bottom);
	check(width > 0 && height > 0, "cropped picture size");
	const vui = read.bit() ? readVui(read, fixedReasons, high10Intra, maxReferences) : undefined;
	if (fixedReasons) trailingBits(read, "SPS trailing bits");
	return {
		id,
		profile,
		baseline,
		high10Intra,
		constraints,
		level,
		width,
		height,
		widthMbs,
		heightUnits,
		frames,
		mbaff,
		frameNumberBits,
		order,
		orderBits,
		deltaOrderAlwaysZero,
		topToBottomOrderOffset,
		maxReferences,
		vui,
	};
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
		case 5: {
			read.bit(); // slice_group_change_direction_flag
			const rate = read.ue() + 1;
			check(groups === 2 && rate <= mapUnits, "PPS changing slice groups");
			return rate;
		}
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
	return 0;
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
	check(!cabac || !sequence.baseline, "Baseline PPS entropy coding");
	// Annex A.2.3 requires CAVLC when the SPS signals Extended compatibility.
	check(!cabac || !(sequence.constraints & 0x20), "Extended PPS entropy coding");
	const bottomFieldOrderPresent = Boolean(read.bit());
	const groups = read.ue() + 1;
	const sliceGroupChangeRate = groups > 1 ? checkSliceGroups(read, groups, sequence) : 0;
	const refsL0 = read.ue() + 1;
	const refsL1 = read.ue() + 1;
	check(refsL0 <= 32 && refsL1 <= 32, "PPS reference index count");
	const weighted = read.bit();
	const bipred = read.bits(2);
	check(bipred <= 2 && (!sequence.baseline || (!weighted && !bipred)), "PPS weighted prediction");
	const initialQp = 26 + read.se();
	const initialQs = 26 + read.se();
	check(
		initialQp >= 0 &&
			initialQp <= 51 &&
			initialQs >= 0 &&
			initialQs <= 51 &&
			Math.abs(read.se()) <= 12,
		"PPS quantizer offset",
	);
	const deblockingPresent = Boolean(read.bit());
	read.bit(); // constrained_intra_pred_flag
	const redundantCountPresent = Boolean(read.bit());
	check(
		!redundantCountPresent || (sequence.profile === 66 && !(sequence.constraints & 0x40)),
		"PPS redundant picture count",
	);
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
	return {
		sequence,
		id,
		cabac,
		bottomFieldOrderPresent,
		sliceGroupChangeRate,
		refsL0,
		refsL1,
		weighted,
		bipred,
		initialQp,
		deblockingPresent,
		redundantCountPresent,
	};
}

export type PictureParameters = ReturnType<typeof readPps>;

// ITU-T H.264 Annex A, Table A-1. Level 1b ranks between 1.0 and 1.1 and
// has different signalling for Baseline/Main and High.
const levels = new Set([
	10, 11, 12, 13, 20, 21, 22, 30, 31, 32, 40, 41, 42, 50, 51, 52, 60, 61, 62,
]);
function levelRank(profile: number, constraints: number, level: number, reason: string) {
	check(profiles.has(profile) && (levels.has(level) || (profile === 100 && level === 9)), reason);
	return level === 9 || (profile !== 100 && level === 11 && constraints & 0x10) ? 10.5 : level;
}

// Annex A.2.1–A.2.4 defines which SPS declarations each decoder supports.
function compatibleProfile(advertised: number, sequence: SequenceParameters) {
	if (advertised === 66) return sequence.baseline;
	const main = sequence.profile === 77 || (sequence.constraints & 0x40) !== 0;
	return main || (advertised === 100 && sequence.profile === 100);
}

/** Check every SPS in an avcC record and require at least one SPS and one PPS. */
export function checkAvcConfig(
	avcC: Buffer,
	width: number,
	height: number,
	strict = false,
	progressiveLimits?: { edge: number; area: number },
) {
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
	const advertisedProfile = read.u8(1);
	const compatibility = read.u8(2);
	const level = read.u8(3);
	const advertisedLevel = strict
		? levelRank(advertisedProfile, compatibility, level, "avcC level indication")
		: 0;
	for (const unit of sps) {
		const facts = readSps(unit, strict);
		if (progressiveLimits) {
			check(facts.frames, "SPS must be progressive");
			// Before cropping, each progressive map unit covers 16 × 16 luma samples.
			const codedWidth = facts.widthMbs * 16;
			const codedHeight = facts.heightUnits * 16;
			check(
				codedWidth <= progressiveLimits.edge &&
					codedHeight <= progressiveLimits.edge &&
					codedWidth * codedHeight <= progressiveLimits.area,
				"SPS coded picture size",
			);
		}
		check(facts.width === width && facts.height === height, "SPS size differs from the track");
		if (strict) {
			// ISO/IEC 14496-15:2024 §5.3.2.1: the profile and level cover every SPS.
			// The flags must be common to all. Level 1b signalling cannot claim High 10 Intra.
			check(
				compatibleProfile(advertisedProfile, facts),
				"avcC profile is incompatible with an SPS",
			);
			const differentSet3 =
				advertisedProfile === 100 && facts.profile !== 100 && compatibility & 0x10;
			check(
				!differentSet3 && (compatibility & facts.constraints) === compatibility,
				"avcC compatibility flags differ from an SPS",
			);
			check(
				levelRank(facts.profile, facts.constraints, facts.level, "SPS level indication") <=
					advertisedLevel,
				"avcC level is lower than an SPS level",
			);
			check(!sequences.has(facts.id), "duplicate SPS ID");
			sequences.set(facts.id, facts);
		}
	}
	if (strict) {
		checkConstraintFlags(advertisedProfile, compatibility, level, "avcC profile constraint flags");
		for (const unit of pps) {
			const picture = readPps(unit, sequences);
			check(!pictures.has(picture.id), "duplicate PPS ID");
			pictures.set(picture.id, picture);
		}
	}
	if (strict && at !== read.length) {
		check(
			advertisedProfile === 100 &&
				read.length === at + 4 &&
				read.u8(at) === 0xfd &&
				read.u8(at + 1) === 0xf8 &&
				read.u8(at + 2) === 0xf8 &&
				read.u8(at + 3) === 0,
			"avcC extension",
		);
	}
	return { lengthBytes, sps, pps, pictures, sequences };
}
