import { type bitReader, readBits } from "./bits";
import { check } from "./errors";

export type HevcReader = ReturnType<typeof bitReader>;

/** H.265 §§7.3.1 and 7.4.2, single-layer NAL header and EBSP framing. */
export function hevcNalHeader(nal: Buffer, maxSublayers: number) {
	check(nal.length >= 2 && !(nal[0] & 0x81) && !(nal[1] & 0xf8), "HEVC NAL header or layer");
	const temporalId = (nal[1] & 7) - 1;
	check(temporalId >= 0 && temporalId < maxSublayers, "HEVC NAL temporal ID");
	return { type: (nal[0] >> 1) & 63, temporalId };
}

function ebspReader(payload: Buffer, complete: boolean) {
	let at = 0;
	let zeros = 0;
	const more = () => at < payload.length;
	return {
		more,
		byte() {
			check(more(), "HEVC RBSP ends early");
			let value = payload[at++];
			if (zeros === 2) {
				check(value >= 3, "HEVC missing emulation prevention");
				if (value === 3) {
					if (!complete && !more()) check(false, "HEVC slice header exceeds its read bound");
					check(more() && payload[at] <= 3, "HEVC invalid emulation prevention");
					value = payload[at++];
					zeros = 0;
				}
			}
			zeros = value === 0 ? zeros + 1 : 0;
			return value;
		},
		consumed: () => at,
	};
}

export function hevcRbsp(payload: Buffer) {
	const rbsp = new Uint8Array(payload.length);
	const source = ebspReader(payload, true);
	let length = 0;
	while (source.more()) rbsp[length++] = source.byte();
	return rbsp.subarray(0, length);
}

export function hevcSliceBits(payload: Buffer, fullLength: number) {
	const source = ebspReader(payload, payload.length === fullLength);
	let last = -1;
	let value = 0;
	const read = readBits(
		payload.length,
		(at) => {
			if (at !== last) {
				value = source.byte();
				last = at;
			}
			return value;
		},
		"HEVC slice header",
	);
	return { ...read, consumed: source.consumed };
}

export function boundedUe(read: HevcReader, max: number, field: string) {
	const value = read.ue();
	check(value <= max, `HEVC ${field}`);
	return value;
}

export function boundedSe(read: HevcReader, min: number, max: number, field: string) {
	const value = read.se();
	check(value >= min && value <= max, `HEVC ${field}`);
	return value;
}

/** H.265 §7.3.2.11–12, both forms align using one stop bit and zeroes. */
export function hevcAlignment(read: HevcReader, complete: boolean) {
	check(read.bit() === 1 && read.bits(read.remaining() % 8) === 0, "HEVC RBSP trailing bits");
	if (complete) check(read.remaining() === 0, "HEVC surplus RBSP bytes");
}

/** D6 treats SEI bodies as opaque after verifying their type, placement and framing. */
export function checkHevcSei(payload: Buffer, prefix: boolean, configuration: boolean) {
	const read = ebspReader(payload, true);
	const extended = (first?: number) => {
		let value = 0;
		while (first !== undefined || read.consumed() < payload.length - 1) {
			const byte = first ?? read.byte();
			first = undefined;
			value += byte;
			if (byte !== 255) return value;
		}
		check(false, "HEVC incomplete SEI field");
	};
	let messages = 0;
	while (read.more()) {
		const first = read.byte();
		if (!read.more()) {
			check(messages > 0 && first === 0x80, "HEVC SEI trailing bits");
			return;
		}
		check(!configuration || messages === 0, "HEVC SEI trailing bits");
		const type = extended(first);
		check(
			type === 5 || (!configuration && prefix && (type === 0 || type === 1 || type === 6)),
			"HEVC SEI payload type or placement",
		);
		const size = extended();
		check(size <= payload.length - read.consumed() - 1, "HEVC SEI payload overruns RBSP");
		check(
			type === 5 ? size >= 16 && (!configuration || size <= 2237) : size > 0,
			"HEVC SEI payload size",
		);
		for (let i = 0; i < size; i++) {
			check(read.more(), "HEVC SEI payload overruns RBSP");
			read.byte();
		}
		check(read.more(), "HEVC SEI payload overruns RBSP");
		messages++;
	}
	check(false, "HEVC SEI trailing bits");
}
