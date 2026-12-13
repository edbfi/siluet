import type { checkAvcConfig } from "./avc";
import { readSlice } from "./avc-slice";
import { bitReader } from "./bits";
import { check } from "./errors";

type Avc = ReturnType<typeof checkAvcConfig>;
type Reader = ReturnType<typeof bitReader>;
type SeiState = {
	firstNal: boolean;
	bufferingPeriod: boolean;
	pictureTiming: boolean;
	recoveryPoint: boolean;
};

const clockCounts = [1, 1, 1, 2, 2, 3, 3, 2, 3];
type Slice = ReturnType<typeof readSlice>;

// H.264 Table 7-5, projected onto the supported slice types P, B and I.
// Each mask covers both forms of the associated slice_type values (e.g. 2 and 7).
const audSliceTypes = [0b100, 0b101, 0b111, 0b000, 0b000, 0b100, 0b101, 0b111];

function clockTimestamp(read: Reader, timeOffsetBits: number) {
	check(read.bits(2) <= 2, "SEI clock scan type");
	read.bit(); // nuit_field_based_flag
	check(read.bits(5) <= 6, "SEI clock counting type");
	const full = read.bit();
	read.bits(2); // discontinuity_flag, cnt_dropped_flag
	read.bits(8); // n_frames
	if (full || read.bit()) {
		check(read.bits(6) <= 59, "SEI clock seconds");
		if (full || read.bit()) {
			check(read.bits(6) <= 59, "SEI clock minutes");
			if (full || read.bit()) check(read.bits(5) <= 23, "SEI clock hours");
		}
	}
	read.bits(timeOffsetBits);
}

function checkPictureStructure(picStruct: number, primary: Slice) {
	// H.264 V16 §D.2.3, Table D-1 (p. 356). Compare the field POCs using only
	// their difference (§8.2.1). Output-order cadence needs decoder state.
	const {
		field,
		bottom,
		picture: { sequence },
		deltaOrder,
	} = primary;
	check(picStruct < clockCounts.length, "SEI picture structure");
	check(
		field ? picStruct === 1 + bottom : picStruct !== 1 && picStruct !== 2,
		"SEI picture structure differs from coded picture",
	);
	if (field) return;
	if (picStruct >= 7)
		check(sequence.vui?.fixedFrameRate, "SEI frame repetition requires a fixed frame rate");
	const bottomMinusTop = sequence.topToBottomOrderOffset + deltaOrder;
	const progressive = picStruct === 0 || picStruct >= 7;
	const orderMatches = progressive
		? bottomMinusTop === 0
		: (picStruct % 2 ? bottomMinusTop : -bottomMinusTop) >= 0;
	check(orderMatches, "SEI picture structure differs from field order");
}

function checkSeiPayload(type: number, payload: Uint8Array, primary: Slice) {
	const read = bitReader(payload, "SEI payload");
	const active = primary.picture;
	const { id, vui, frameNumberBits, high10Intra } = active.sequence;
	switch (type) {
		case 0: {
			check(read.ue() === id, "SEI sequence parameter set");
			for (const hrd of [vui?.nalHrd, vui?.vclHrd]) {
				if (hrd) {
					for (let i = 0; i < hrd.count; i++) {
						check(read.bits(hrd.initialDelayBits) > 0, "SEI initial CPB removal delay");
						read.bits(hrd.initialDelayBits); // initial_cpb_removal_delay_offset
					}
				}
			}
			break;
		}
		case 1: {
			const hrd = vui?.nalHrd ?? vui?.vclHrd;
			if (hrd) {
				read.bits(hrd.removalDelayBits);
				const outputDelay = read.bits(hrd.outputDelayBits);
				check(!high10Intra || outputDelay === 0, "High 10 Intra SEI DPB output delay");
			}
			if (vui?.pictureStructure) {
				const picStruct = read.bits(4);
				checkPictureStructure(picStruct, primary);
				for (let i = 0; i < clockCounts[picStruct]; i++) {
					if (read.bit()) clockTimestamp(read, hrd?.timeOffsetBits ?? 24);
				}
			}
			break;
		}
		case 6:
			check(read.ue() < 2 ** frameNumberBits, "SEI recovery frame count");
			read.bits(2); // exact_match_flag, broken_link_flag
			check(read.bits(2) <= (active.sliceGroupChangeRate ? 2 : 0), "SEI recovery slice group");
			break;
	}
	// No payload extension is defined for these messages in this profile. Allow only
	// the single alignment bit and zero padding when the defined syntax is unaligned.
	const left = read.remaining();
	check(left === 0 || (left < 8 && read.bits(left) === 2 ** (left - 1)), "SEI payload alignment");
}

// ITU-T H.264 §7.3.1, §7.3.2 and Annex D. Read SEI payload lengths in RBSP
// bytes without allocating a second copy of a potentially large NAL unit.
function removableSei(bytes: Buffer, primary: Slice, sei: SeiState) {
	let at = 0;
	let zeros = 0;
	function byte() {
		check(at < bytes.length, "SEI ends early");
		let value = bytes[at++];
		if (zeros === 2) {
			check(value >= 3, "missing SEI emulation prevention");
			if (value === 3) {
				check(at < bytes.length && bytes[at] <= 3, "invalid SEI emulation prevention");
				value = bytes[at++];
				zeros = 0;
			}
		}
		zeros = value === 0 ? zeros + 1 : 0;
		return value;
	}
	function extended() {
		let value = 0;
		let next = byte();
		while (next === 255) {
			value += next;
			next = byte();
		}
		return value + next;
	}
	let user = false;
	let other = false;
	while (at < bytes.length - 1) {
		const type = extended();
		check(type === 0 || type === 1 || type === 5 || type === 6, "unsupported SEI payload type");
		check(type !== 0 || (sei.firstNal && !user && !other), "SEI buffering period order");
		check(type !== 1 || !sei.pictureTiming, "duplicate SEI picture timing");
		const size = extended();
		check(size >= (type === 5 ? 16 : type === 1 ? 0 : 1), "SEI payload is too short");
		check(size <= bytes.length - at - 1, "SEI payload exceeds its NAL unit");
		user ||= type === 5;
		other ||= type !== 5;
		check(!(user && other), "mixed user-data SEI");
		if (type === 5) {
			for (let i = 0; i < size; i++) byte();
		} else {
			// A buffering period has at most two HRDs, each with 32 pairs of
			// 32-bit delays, plus the SPS ID and alignment.
			check(size <= 514, "SEI payload exceeds the supported syntax");
			const payload = new Uint8Array(size);
			for (let i = 0; i < size; i++) payload[i] = byte();
			checkSeiPayload(type, payload, primary);
			sei.bufferingPeriod ||= type === 0;
			sei.pictureTiming ||= type === 1;
			sei.recoveryPoint ||= type === 6;
		}
	}
	check((user || other) && at === bytes.length - 1 && byte() === 0x80, "SEI trailing bits");
	sei.firstNal = false;
	return user;
}

function checkNonVcl(nal: Buffer, type: number, avc: Avc) {
	const referenced = (nal[0] & 0x60) !== 0;
	switch (type) {
		case 7:
		case 8:
			check(
				(type === 7 ? avc.sps : avc.pps).some((unit) => unit.equals(nal)),
				"in-band parameter set differs from avcC",
			);
			break;
		case 9:
			check(!referenced && nal.length === 2 && (nal[1] & 0x1f) === 0x10, "access unit delimiter");
			break;
		case 10:
		case 11:
			check(!referenced && nal.length === 1, "end marker NAL");
			break;
		case 12:
			check(!referenced && nal.length >= 2 && nal[nal.length - 1] === 0x80, "filler NAL payload");
			// A filler NAL can span nearly 8 MiB. Avoid a callback per byte on each pass.
			for (let i = 1; i < nal.length - 1; i++)
				if (nal[i] !== 0xff) check(false, "filler NAL payload");
			break;
		default:
			check(false, "unsupported NAL type");
	}
}

function nalEnd(sample: Buffer, at: number, lengthBytes: number) {
	const start = at + lengthBytes;
	check(start <= sample.length, "NAL length prefix ends early");
	const size = sample.readUIntBE(at, lengthBytes);
	const end = start + size;
	check(size > 0 && end <= sample.length, "NAL length exceeds its sample");
	return end;
}

/** Resolve the first picture's parameter sets before validating its prefix SEI. */
function firstSlice(sample: Buffer, avc: Avc) {
	let at = 0;
	while (at < sample.length) {
		const end = nalEnd(sample, at, avc.lengthBytes);
		const start = at + avc.lengthBytes;
		const header = sample[start];
		check(header < 0x80, "forbidden NAL header bit");
		const type = header & 0x1f;
		if (type === 1 || type === 5) return { at, slice: readSlice(sample.subarray(start, end), avc) };
		at = end;
	}
	check(false, "sample lacks a coded picture");
}

// ITU-T H.264 §7.4.1.2.4. Opposite field pictures start separate access units.
// MBAFF macroblock pairs stay within their frame picture. Compare nal_ref_idc by presence.
function samePicture(first: Slice, next: Slice) {
	return (
		first.picture === next.picture &&
		first.frame === next.frame &&
		first.field === next.field &&
		first.bottom === next.bottom &&
		first.referenced === next.referenced &&
		first.order === next.order &&
		first.deltaOrder === next.deltaOrder &&
		first.idr === next.idr &&
		first.idrId === next.idrId
	);
}

// ITU-T H.264 §7.4.3.3 requires equal marking in the slices of each coded picture.
function sameMarking(first: Slice["marking"], next: Slice["marking"]) {
	return (
		first === next ||
		(Array.isArray(first) &&
			Array.isArray(next) &&
			first.length === next.length &&
			first.every((value, i) => value === next[i]))
	);
}

// H.264 §7.4.3 permits a non-IDR substitute with an equivalent MMCO reset.
// With MMCO 5, §7.4.3.3 allows only MMCOs 4 and 6 alongside it, at most once each.
function matchesIdrMarking(primary: Slice, redundant: Slice) {
	const { marking } = redundant;
	if (redundant.idr) return sameMarking(primary.marking, marking);
	if (typeof primary.marking !== "number" || !Array.isArray(marking)) return false;
	if (primary.marking & 1) return sameMarking(marking, [5, 4, 1, 6, 0]);
	return (
		sameMarking(marking, [5]) ||
		(marking.length === 3 &&
			((marking[0] === 5 && marking[1] === 4) || (marking[0] === 4 && marking[2] === 5)))
	);
}

function accessUnit(primary: Slice) {
	check(primary.redundant === 0, "sample starts with a redundant coded picture");
	let current = primary;
	let lastMacroblock = -1;
	let sliceTypes = 0;
	let uniformSliceType = false;
	let allowedPrimaryTypes = 0b111;
	// Annex A permits arbitrary slice order for Baseline without Main compatibility.
	const { sequence } = primary.picture;
	const arbitraryOrder = sequence.profile === 66 && !(sequence.constraints & 0x40);
	const addresses = arbitraryOrder ? new Set<number>() : undefined;
	return {
		delimit(primaryPicType: number) {
			allowedPrimaryTypes = audSliceTypes[primaryPicType];
		},
		visit(slice: Slice) {
			if (slice.redundant === current.redundant) {
				check(samePicture(current, slice), "sample contains more than one coded picture");
				check(
					sameMarking(current.marking, slice.marking),
					"reference picture marking differs within picture",
				);
				check(
					slice.groupCycle === current.groupCycle,
					"slice group change cycle differs within picture",
				);
			} else {
				check(
					slice.redundant > current.redundant &&
						slice.picture.sequence === sequence &&
						slice.picture.bottomFieldOrderPresent === primary.picture.bottomFieldOrderPresent &&
						slice.field === primary.field &&
						slice.bottom === primary.bottom &&
						slice.referenced === primary.referenced &&
						(!primary.idr || !slice.idr || slice.idrId === primary.idrId),
					"sample redundant picture order or identity",
				);
				if (primary.idr)
					check(
						matchesIdrMarking(primary, slice),
						"redundant picture reference marking differs from IDR",
					);
				if (current === primary && addresses)
					check(addresses.has(0), "primary picture lacks its first macroblock");
				current = slice;
				lastMacroblock = -1;
				sliceTypes = 0;
				uniformSliceType = false;
				addresses?.clear();
			}
			if (addresses) {
				check(!addresses.has(slice.firstMacroblock), "duplicate slice macroblock address");
				addresses.add(slice.firstMacroblock);
			} else {
				check(
					slice !== primary || slice.firstMacroblock === 0,
					"primary picture lacks its first macroblock",
				);
				check(slice.firstMacroblock > lastMacroblock, "slice macroblock order");
				lastMacroblock = slice.firstMacroblock;
			}
			const typeBit = 1 << (slice.sliceType % 5);
			if (slice.redundant === 0)
				check(allowedPrimaryTypes & typeBit, "access unit delimiter primary picture type");
			sliceTypes |= typeBit;
			uniformSliceType ||= slice.sliceType >= 5;
			check(!uniformSliceType || sliceTypes === typeBit, "slice types differ within picture");
		},
		finish() {
			if (current === primary && addresses)
				check(addresses.has(0), "primary picture lacks its first macroblock");
		},
	};
}

/** Scan track samples in decode order to establish picture and sequence boundaries. */
export function avcTrackScanner(avc: Avc) {
	let previous: ReturnType<typeof scanAvcSample> | undefined;
	return (sample: Buffer) => {
		check(!previous?.endedStream, "access unit after end of stream");
		const scanned = scanAvcSample(sample, avc);
		const { primary } = scanned;
		// H.264 §7.4.1.2.1–2: an IDR starts a new sequence even without an end marker.
		// avcC gives each SPS ID a unique entry, and any in-band copy must match.
		if (!primary.idr) {
			check(
				previous && !previous.endedSequence,
				"coded video sequence must start with an IDR picture",
			);
			check(
				primary.picture.sequence === previous.primary.picture.sequence,
				"active SPS changes within a coded video sequence",
			);
		}
		check(
			!previous || !samePicture(previous.primary, primary),
			"adjacent samples repeat a primary coded picture",
		);
		// Adjacent IDR access units require different IDs even when other fields differ (§7.4.3).
		check(
			!primary.idr || !previous?.primary.idr || primary.idrId !== previous.primary.idrId,
			"adjacent IDR pictures repeat an IDR picture ID",
		);
		previous = scanned;
		return scanned;
	};
}

/** Visit original byte ranges that survive cleaning, including their NAL length prefixes. */
export function scanAvcSample(
	sample: Buffer,
	avc: Avc,
	keep?: (start: number, end: number) => void,
) {
	const { at: firstVcl, slice: primary } = firstSlice(sample, avc);
	const picture = accessUnit(primary);
	const sei: SeiState = {
		firstNal: true,
		bufferingPeriod: false,
		pictureTiming: false,
		recoveryPoint: false,
	};
	let endedSequence = false;
	let endedStream = false;
	let at = 0;
	let run = 0;
	let removed = 0;
	while (at < sample.length) {
		const start = at + avc.lengthBytes;
		const end = nalEnd(sample, at, avc.lengthBytes);
		const nal = sample.subarray(start, end);
		const header = nal[0];
		check(header < 0x80, "forbidden NAL header bit");
		const type = header & 0x1f;
		if (type === 1 || type === 5) {
			check(!endedSequence, "coded slice after end of sequence");
			const slice = at === firstVcl ? primary : readSlice(nal, avc);
			picture.visit(slice);
		} else if (type === 6) {
			check(at < firstVcl, "SEI after coded slices");
			check(!(header & 0x60), "SEI NAL header");
			if (removableSei(nal.subarray(1), primary, sei)) {
				if (run < at) keep?.(run, at);
				removed += end - at;
				run = end;
			}
		} else {
			checkNonVcl(nal, type, avc);
			if (type === 7 || type === 8) check(at < firstVcl, "parameter set after coded slices");
			if (type === 9) {
				check(at === 0, "access unit delimiter is not first");
				picture.delimit(nal[1] >>> 5);
			}
			if (type === 10) {
				check(at > firstVcl && !endedSequence, "end of sequence NAL order");
				endedSequence = true;
			}
			if (type === 11) {
				check(end === sample.length, "end of stream is not last");
				endedStream = true;
			}
			if (type === 12) check(at > firstVcl, "filler before coded slices");
		}
		at = end;
	}
	picture.finish();
	// H.264 §D.2.2–3 and §E.2.1. This file profile has no out-of-band HRD signalling.
	const vui = primary.picture.sequence.vui;
	const hasHrd = Boolean(vui?.nalHrd || vui?.vclHrd);
	const requiresTiming = hasHrd || Boolean(vui?.pictureStructure);
	check(!sei.bufferingPeriod || hasHrd, "unexpected SEI buffering period");
	check(
		!(hasHrd && (primary.idr || sei.recoveryPoint)) || sei.bufferingPeriod,
		"missing SEI buffering period",
	);
	check(
		sei.pictureTiming === requiresTiming,
		sei.pictureTiming ? "unexpected SEI picture timing" : "missing SEI picture timing",
	);
	if (run < at) keep?.(run, at);
	return { length: sample.length - removed, primary, endedSequence, endedStream };
}
