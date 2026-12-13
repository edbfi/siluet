import { expect, test } from "bun:test";
import { aacBandOffsets } from "./aac-bands";
import { UnsupportedVideoError } from "./errors";

test("AAC band boundaries span a whole window in multiples of four lines", () => {
	for (const [rate, long, reduced, short] of [
		[48000, 49, 49, 14],
		[44100, 49, 49, 14],
		[32000, 51, 49, 14],
		[24000, 47, 46, 15],
		[22050, 47, 46, 15],
		[16000, 43, 42, 15],
		[12000, 43, 42, 15],
		[11025, 43, 42, 15],
		[8000, 40, 40, 15],
		[7350, 40, 40, 15],
	]) {
		for (const frame of [1024, 960]) {
			for (const isShort of [true, false]) {
				const offsets = aacBandOffsets(rate, frame, isShort);
				const count = isShort ? short : frame === 960 ? reduced : long;
				expect(offsets).toHaveLength(count + 1);
				expect(offsets[0]).toBe(0);
				expect(offsets.at(-1)).toBe(isShort ? frame / 8 : frame);
				expect(offsets.every((value, i) => value % 4 === 0 && (!i || value > offsets[i - 1]))).toBe(
					true,
				);
			}
		}
	}
});

test("960 and 120 lines end the last band without rescaling earlier bands", () => {
	expect(aacBandOffsets(32000, 1024, false).slice(-5)).toEqual([896, 928, 960, 992, 1024]);
	expect(aacBandOffsets(32000, 960, false).slice(-3)).toEqual([896, 928, 960]);
	expect(aacBandOffsets(44100, 960, true)).toEqual([
		0, 4, 8, 12, 16, 20, 28, 36, 44, 56, 68, 80, 96, 112, 120,
	]);
	expect(aacBandOffsets(8000, 960, true).slice(-6)).toEqual([52, 60, 72, 88, 108, 120]);
	expect(aacBandOffsets(12000, 1024, true).slice(-8)).toEqual([32, 40, 48, 60, 72, 88, 108, 128]);
	expect(aacBandOffsets(22050, 960, true).slice(-6)).toEqual([52, 64, 76, 92, 108, 120]);
});

test("explicit AAC rates select the applicable band table at each crossover", () => {
	for (const [threshold, above, below] of [
		[37566, 44100, 32000],
		[27713, 32000, 24000],
		[18783, 22050, 16000],
		[9391, 11025, 8000],
	]) {
		for (const short of [true, false]) {
			expect(aacBandOffsets(threshold, 1024, short)).toEqual(aacBandOffsets(above, 1024, short));
			expect(aacBandOffsets(threshold - 1, 1024, short)).toEqual(
				aacBandOffsets(below, 1024, short),
			);
		}
	}
});

test("refuses unsupported rates and frame lengths", () => {
	for (const [rate, length] of [
		[0, 960],
		[48001, 1024],
		[44100, 512],
	]) {
		expect(() => aacBandOffsets(rate, length, false)).toThrow(UnsupportedVideoError);
	}
});
