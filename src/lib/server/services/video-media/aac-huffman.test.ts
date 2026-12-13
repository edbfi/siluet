import { expect, test } from "bun:test";
import { readScaleFactor, readSpectralData } from "./aac-huffman";
import { scaleFactorCounts, scaleFactorDeltas, spectralBooks } from "./aac-tables";
import { bitReader } from "./bits";
import { UnsupportedVideoError } from "./errors";

// Put the last bit at the end of the buffer so even a one-bit overread fails.
function reader(...fields: string[]) {
	const binary = fields.join("");
	const bytes = Buffer.alloc(Math.ceil(binary.length / 8));
	const pad = bytes.length * 8 - binary.length;
	for (let i = 0; i < binary.length; i++) {
		if (binary[i] === "1") bytes[(i + pad) >> 3] |= 128 >> ((i + pad) & 7);
	}
	const bits = bitReader(bytes, "AAC");
	bits.bits(pad);
	return bits;
}

test("scale factor symbols give signed deltas and leave the following code intact", () => {
	const bits = reader(
		"0",
		"100",
		"1010",
		"111111111111101000",
		"1111111111111110011",
		"1111111111111010010",
		"1111111111111110010",
	);
	expect(Array.from({ length: 7 }, () => readScaleFactor(bits))).toEqual([
		0, -1, 1, -60, 60, 38, 43,
	]);
	expect(bits.remaining()).toBe(0);
	expect(() => readScaleFactor(reader("1".repeat(18)))).toThrow(UnsupportedVideoError);
});

test("each spectral book reads exactly two tuples, with signs only for unsigned nonzero lines", () => {
	// Codewords and any sign bits, in transmission order.
	for (const [book, first, second] of [
		[1, "0", "111100111"],
		[2, "1101011", "000"],
		[3, "1111101110" + "1010", "0"],
		[4, "0000" + "0101", "11110001" + "11"],
		[5, "0", "1111101011"],
		[6, "11101100", "0000"],
		[7, "111110001" + "10", "0"],
		[8, "000" + "01", "1110001" + "1"],
		[9, "0", "111111001001" + "01"],
		[10, "111010111" + "10", "0000" + "10"],
		[11, "0000", "111000100" + "11"],
	] as const) {
		const bits = reader(first, second, "101");
		const lines = book <= 4 ? 8 : 4;
		readSpectralData(bits, book, lines);
		expect(bits.remaining()).toBe(3);
		expect(bits.bits(3)).toBe(5);
		expect(() => readSpectralData(reader((first + second).slice(0, -1)), book, lines)).toThrow(
			UnsupportedVideoError,
		);
	}
});

test("book 11 consumes all signs before the escapes, including magnitudes 16 and 8191", () => {
	const small = "0" + "0000";
	const large = "111111110" + "111111111111";
	const bits = reader(
		"00100" + "11",
		small,
		large, // (16,16)
		"111000010" + "1",
		small, // (16,0)
		"1110001110" + "0",
		large, // (0,16)
		"10101110" + "10",
		small, // (1,16)
	);
	readSpectralData(bits, 11, 8);
	expect(bits.remaining()).toBe(0);
});

test("refuses oversized or incomplete escape values, missing signs and invalid spectral sections", () => {
	for (const bits of [
		"00100" + "1",
		"00100" + "11" + "00000",
		"111000010" + "0" + "100000",
		"111000010" + "1" + "1111111110" + "0000000000000",
	]) {
		expect(() => readSpectralData(reader(bits), 11, 2)).toThrow(UnsupportedVideoError);
	}
	for (const [book, lines] of [
		[0, 2],
		[12, 2],
		[13, 2],
		[15, 2],
		[1, 2],
		[5, 3],
		[6, -2],
		[7, 1026],
	]) {
		expect(() => readSpectralData(reader("0".repeat(1024)), book, lines)).toThrow(
			UnsupportedVideoError,
		);
	}
});

test("every AAC book has a complete prefix tree and covers its alphabet once", () => {
	const counts = [scaleFactorCounts, ...spectralBooks.map((book) => book.counts)];
	expect(counts.map((row) => row.reduce((sum, n) => sum + n, 0))).toEqual([
		121, 81, 81, 81, 81, 81, 81, 64, 64, 169, 169, 289,
	]);
	for (const row of counts) {
		let open = 1;
		for (const count of row) {
			expect(open).toBeGreaterThan(0);
			open = 2 * open - count;
		}
		expect(open).toBe(0);
	}
	expect(scaleFactorDeltas.toSorted((a, b) => a - b)).toEqual(
		Array.from({ length: 121 }, (_, i) => i - 60),
	);
	for (const [i, book] of spectralBooks.entries()) {
		if (!book.unsigned) continue;
		const size = book.unsigned.base ** (i < 4 ? 4 : 2);
		expect(book.unsigned.indices.toSorted((a, b) => a - b)).toEqual(
			Array.from({ length: size }, (_, n) => n),
		);
	}
});
