import { type checkAvcConfig, checkSlicePrefix } from "./avc";
import { check } from "./errors";

type Avc = ReturnType<typeof checkAvcConfig>;

// ITU-T H.264 §7.3.1, §7.3.2 and Annex D. Read SEI payload lengths in RBSP
// bytes without allocating a second copy of a potentially large NAL unit.
function removableSei(bytes: Buffer) {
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
		for (let i = 0; i < size; i++) byte();
		user ||= type === 5;
		other ||= type !== 5;
		check(!(user && other), "mixed user-data SEI");
	}
	check((user || other) && at === bytes.length - 1 && byte() === 0x80, "SEI trailing bits");
	return user;
}

/** Start codes cannot occur in an EBSP. VCL can end in an escaped CABAC zero word. */
function checkEbsp(nal: Buffer, vcl: boolean) {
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

function removeNal(nal: Buffer, avc: Avc) {
	const header = nal[0];
	const type = header & 0x1f;
	const referenced = (header & 0x60) !== 0;
	check(header < 0x80, "forbidden NAL header bit");
	switch (type) {
		case 1:
		case 5:
			check(nal.length > 1 && (type === 1 || referenced), "coded slice NAL header or size");
			checkEbsp(nal, true);
			check(nal[nal.length - 1] !== 0, "coded slice trailing byte");
			checkSlicePrefix(nal, type === 5);
			break;
		case 6:
			check(!referenced, "SEI NAL header");
			return removableSei(nal.subarray(1));
		case 7:
		case 8:
			check(
				(type === 7 ? avc.sps : avc.pps).some((unit) => unit.equals(nal)),
				"in-band parameter set differs from avcC",
			);
			checkEbsp(nal, false);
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

/** Visit original byte ranges that survive cleaning, including their NAL length prefixes. */
export function scanAvcSample(
	sample: Buffer,
	avc: Avc,
	keep?: (start: number, end: number) => void,
) {
	let at = 0;
	let run = 0;
	let removed = 0;
	while (at < sample.length) {
		const start = at + avc.lengthBytes;
		check(start <= sample.length, "NAL length prefix ends early");
		const size = sample.readUIntBE(at, avc.lengthBytes);
		const end = start + size;
		check(size > 0 && end <= sample.length, "NAL length exceeds its sample");
		if (removeNal(sample.subarray(start, end), avc)) {
			if (run < at) keep?.(run, at);
			removed += end - at;
			run = end;
		}
		at = end;
	}
	check(removed < sample.length, "SEI removal empties a sample");
	if (run < at) keep?.(run, at);
	return sample.length - removed;
}
