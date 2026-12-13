import { scaleFactorCounts, scaleFactorDeltas, spectralBooks } from "./aac-tables";
import type { bitReader } from "./bits";
import { check, UnsupportedVideoError } from "./errors";

type Bits = Pick<ReturnType<typeof bitReader>, "bit" | "bits">;

// The AAC codes are canonical. At each depth the first 'count' remaining
// prefixes are leaves. Only the rest can extend into the next level.
function readRank(bits: Bits, counts: readonly number[]) {
	let prefix = 0;
	let rank = 0;
	for (const count of counts) {
		prefix = prefix * 2 + bits.bit();
		if (prefix < count) return rank + prefix;
		prefix -= count;
		rank += count;
	}
	throw new UnsupportedVideoError("AAC Huffman code");
}

/** Differential scale factor in [-60, 60], also used for noise and intensity. */
export function readScaleFactor(bits: Bits) {
	return scaleFactorDeltas[readRank(bits, scaleFactorCounts)];
}

// ISO/IEC 14496-3 §4.6.1.3 and §4.6.3. The leading 1 is implicit. The
// largest allowed magnitude (8191) has 12 further bits.
function readEscape(bits: Bits) {
	let width = 4;
	while (bits.bit()) {
		width++;
		check(width <= 12, "AAC escape magnitude");
	}
	bits.bits(width);
}

/** Walk a spectral section in transmission order without reconstructing audio. */
export function readSpectralData(bits: Bits, codebook: number, coefficients: number) {
	const book = spectralBooks[codebook - 1];
	check(book, "AAC spectral codebook");
	const dimension = codebook <= 4 ? 4 : 2;
	check(
		coefficients >= 0 && coefficients <= 1024 && coefficients % dimension === 0,
		"AAC spectral section width",
	);
	for (let line = 0; line < coefficients; line += dimension) {
		const rank = readRank(bits, book.counts);
		if (!book.unsigned) continue;
		const { base, indices } = book.unsigned;
		let index = indices[rank];
		let escapes = 0;
		// Only the counts matter. Each nonzero line has a sign, followed
		// after all signs by one escape per magnitude of 16 (book 11).
		while (index > 0) {
			const magnitude = index % base;
			if (magnitude) bits.bit();
			if (magnitude === 16) escapes++;
			index = Math.floor(index / base);
		}
		for (let i = 0; i < escapes; i++) readEscape(bits);
	}
}
