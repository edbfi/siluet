import {
	type checkAvcConfig,
	checkEbsp,
	type PictureParameters,
	sliceParameters,
	slicePrefixBytes,
} from "./avc";
import { bitReader } from "./bits";
import { check } from "./errors";

type Avc = ReturnType<typeof checkAvcConfig>;
type Reader = ReturnType<typeof bitReader>;

const clockCounts = [1, 1, 1, 2, 2, 3, 3, 2, 3];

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

function checkSeiPayload(type: number, payload: Uint8Array, avc: Avc, active: PictureParameters) {
	const read = bitReader(payload, "SEI payload");
	const { vui, frameNumberBits } = active.sequence;
	switch (type) {
		case 0: {
			const sequence = avc.sequences.get(read.ue());
			check(sequence === active.sequence, "SEI sequence parameter set");
			for (const hrd of [sequence.vui?.nalHrd, sequence.vui?.vclHrd]) {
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
				read.bits(hrd.outputDelayBits);
			}
			if (vui?.pictureStructure) {
				const picStruct = read.bits(4);
				check(picStruct < clockCounts.length, "SEI picture structure");
				for (let i = 0; i < clockCounts[picStruct]; i++) {
					if (read.bit()) clockTimestamp(read, hrd?.timeOffsetBits ?? 24);
				}
			}
			break;
		}
		case 6:
			check(read.ue() < 2 ** frameNumberBits, "SEI recovery frame count");
			read.bits(2); // exact_match_flag, broken_link_flag
			check(read.bits(2) <= (active.changingSliceGroups ? 2 : 0), "SEI recovery slice group");
			break;
	}
	// No payload extension is defined for these messages in this profile. Allow only
	// the single alignment bit and zero padding when the defined syntax is unaligned.
	const left = read.remaining();
	check(left === 0 || (left < 8 && read.bits(left) === 2 ** (left - 1)), "SEI payload alignment");
}

// ITU-T H.264 §7.3.1, §7.3.2 and Annex D. Read SEI payload lengths in RBSP
// bytes without allocating a second copy of a potentially large NAL unit.
function removableSei(bytes: Buffer, avc: Avc, active: PictureParameters) {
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
			checkSeiPayload(type, payload, avc, active);
		}
	}
	check((user || other) && at === bytes.length - 1 && byte() === 0x80, "SEI trailing bits");
	return user;
}

function removeNal(nal: Buffer, avc: Avc, active: PictureParameters) {
	const header = nal[0];
	const type = header & 0x1f;
	const referenced = (header & 0x60) !== 0;
	check(header < 0x80, "forbidden NAL header bit");
	switch (type) {
		case 1:
		case 5: {
			check(nal.length > 1 && (type === 1 || referenced), "coded slice NAL header or size");
			checkEbsp(nal, true);
			check(nal[nal.length - 1] !== 0, "coded slice trailing byte");
			const picture = sliceParameters(nal, type === 5, avc);
			check(picture.sequence === active.sequence, "sample changes sequence parameter set");
			break;
		}
		case 6:
			check(!referenced, "SEI NAL header");
			return removableSei(nal.subarray(1), avc, active);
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
			check(
				!referenced &&
					nal.length >= 2 &&
					nal[nal.length - 1] === 0x80 &&
					nal.subarray(1, -1).every((byte) => byte === 0xff),
				"filler NAL payload",
			);
			break;
		default:
			check(false, "unsupported NAL type");
	}
	return false;
}

function nalEnd(sample: Buffer, at: number, lengthBytes: number) {
	const start = at + lengthBytes;
	check(start <= sample.length, "NAL length prefix ends early");
	const size = sample.readUIntBE(at, lengthBytes);
	const end = start + size;
	check(size > 0 && end <= sample.length, "NAL length exceeds its sample");
	return end;
}

/** SEI can precede its picture, so read the first coded slice's parameter-set ID up front. */
function sampleSequence(sample: Buffer, avc: Avc) {
	let at = 0;
	while (at < sample.length) {
		const end = nalEnd(sample, at, avc.lengthBytes);
		const start = at + avc.lengthBytes;
		const type = sample[start] & 0x1f;
		if (type === 1 || type === 5) {
			const nal = sample.subarray(start, end);
			check(nal[0] < 0x80, "forbidden NAL header bit");
			check(nal.length > 1 && (type === 1 || nal[0] & 0x60), "coded slice NAL header or size");
			// Check the slice prefix's byte framing before interpreting it.
			checkEbsp(nal.subarray(0, slicePrefixBytes), true);
			return sliceParameters(nal, type === 5, avc);
		}
		at = end;
	}
	check(false, "sample lacks a coded picture");
}

/** Visit original byte ranges that survive cleaning, including their NAL length prefixes. */
export function scanAvcSample(
	sample: Buffer,
	avc: Avc,
	keep?: (start: number, end: number) => void,
) {
	const active = sampleSequence(sample, avc);
	let at = 0;
	let run = 0;
	let removed = 0;
	while (at < sample.length) {
		const start = at + avc.lengthBytes;
		const end = nalEnd(sample, at, avc.lengthBytes);
		if (removeNal(sample.subarray(start, end), avc, active)) {
			if (run < at) keep?.(run, at);
			removed += end - at;
			run = end;
		}
		at = end;
	}
	if (run < at) keep?.(run, at);
	return sample.length - removed;
}
