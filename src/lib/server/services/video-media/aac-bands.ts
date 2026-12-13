import { check } from "./errors";

// ISO/IEC 14496-3:2009 §4.5.4, Tables 4.129–4.137. Band starts in spectral lines
// for the input profile, checked against the public-domain JAADec data in
// src/main/java/net/sourceforge/jaad/aac/syntax/ScaleFactorBands.java at
// https://github.com/DV8FromTheWorld/JAADec/tree/28b460de7300aaaa80f5617f9ea3d47ce7462622
// GOST R 53556.4-2013 Tables 129–137 give the shorter windows in parentheses.
// For 11.025–16 kHz short band 8, use 32 per ISO/IEC 13818-7:2004 Table 51
// and JAADec. The GOST transcription at rags.ru gives 36 in Table 134.
// For 960/120 the boundaries stay fixed up to the shorter terminal offset.
function windows(long: number[], short: number[]) {
	return {
		1024: { long, short },
		960: {
			long: [...long.filter((line) => line < 960), 960],
			short: [...short.slice(0, -1), 120],
		},
	};
}

const sharedLong = [
	0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 88, 96, 108, 120, 132, 144, 160, 176,
	196, 216, 240, 264, 292, 320, 352, 384, 416, 448, 480, 512, 544, 576, 608, 640, 672, 704, 736,
	768, 800, 832, 864, 896, 928,
];
const sharedShort = [0, 4, 8, 12, 16, 20, 28, 36, 44, 56, 68, 80, 96, 112, 128];
const bands48 = windows([...sharedLong, 1024], sharedShort);
const bands32 = windows([...sharedLong, 960, 992, 1024], sharedShort);
const bands24 = windows(
	[
		0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 52, 60, 68, 76, 84, 92, 100, 108, 116, 124, 136,
		148, 160, 172, 188, 204, 220, 240, 260, 284, 308, 336, 364, 396, 432, 468, 508, 552, 600, 652,
		704, 768, 832, 896, 960, 1024,
	],
	[0, 4, 8, 12, 16, 20, 24, 28, 36, 44, 52, 64, 76, 92, 108, 128],
);
const bands16 = windows(
	[
		0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80, 88, 100, 112, 124, 136, 148, 160, 172, 184, 196, 212,
		228, 244, 260, 280, 300, 320, 344, 368, 396, 424, 456, 492, 532, 572, 616, 664, 716, 772, 832,
		896, 960, 1024,
	],
	[0, 4, 8, 12, 16, 20, 24, 28, 32, 40, 48, 60, 72, 88, 108, 128],
);
const bands8 = windows(
	[
		0, 12, 24, 36, 48, 60, 72, 84, 96, 108, 120, 132, 144, 156, 172, 188, 204, 220, 236, 252, 268,
		288, 308, 328, 348, 372, 396, 420, 448, 476, 508, 544, 580, 620, 664, 712, 764, 820, 880, 944,
		1024,
	],
	[0, 4, 8, 12, 16, 20, 24, 28, 36, 44, 52, 60, 72, 88, 108, 128],
);

// Explicit frequencies use the same tables as indexed rates. Adjacent ranges
// with identical bands are combined (ISO/IEC 14496-3:1999/Cor.1:2001 Table 4.5.1).
function bands(sampleRate: number) {
	if (sampleRate >= 37566) return bands48;
	if (sampleRate >= 27713) return bands32;
	if (sampleRate >= 18783) return bands24;
	if (sampleRate >= 9391) return bands16;
	return bands8;
}

/** One window, including the end offset. There are offsets.length - 1 bands. */
export function aacBandOffsets(
	sampleRate: number,
	frameLength: number,
	short: boolean,
): readonly number[] {
	check(Number.isInteger(sampleRate) && sampleRate > 0 && sampleRate <= 48000, "AAC sample rate");
	check(frameLength === 960 || frameLength === 1024, "AAC frame length");
	const offsets = bands(sampleRate)[frameLength];
	return short ? offsets.short : offsets.long;
}
