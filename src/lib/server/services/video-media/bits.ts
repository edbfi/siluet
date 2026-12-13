import { check } from "./errors";

/** A bounded MSB-first bit reader for codec configuration records. */
export function bitReader(bytes: Uint8Array, what: string) {
	return readBits(bytes.length, (at) => bytes[at], what);
}

/** Read a bounded byte source on demand, leaving unread coded payload untouched. */
export function readBits(length: number, byteAt: (at: number) => number, what: string) {
	let position = 0;
	const bit = () => {
		check(position < length * 8, `${what} ends early`);
		const value = (byteAt(position >> 3) >> (7 - (position & 7))) & 1;
		position++;
		return value;
	};
	const bits = (count: number) => {
		let value = 0;
		for (let i = 0; i < count; i++) value = value * 2 + bit();
		return value;
	};
	/** Unsigned exp-Golomb, limited to 32-bit codes. */
	const ue = () => {
		let zeros = 0;
		while (!bit()) check(++zeros < 32, `${what} has an oversized code`);
		return 2 ** zeros - 1 + bits(zeros);
	};
	return {
		bit,
		bits,
		/** Consume opaque bytes through the source, including any escape checks. */
		skipBytes(count: number) {
			check(count * 8 <= length * 8 - position, `${what} ends early`);
			for (let i = 0; i < count; i++) {
				position += 8;
				byteAt((position - 1) >> 3);
			}
		},
		/** The bits left unread. */
		remaining: () => length * 8 - position,
		ue,
		se() {
			const code = ue();
			return code % 2 ? (code + 1) / 2 : -code / 2;
		},
	};
}
