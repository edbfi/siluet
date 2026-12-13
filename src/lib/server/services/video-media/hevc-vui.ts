import type { SavedVideoFormat } from "../../../shared/gallery/video-format";
import { check } from "./errors";
import { boundedUe, type HevcReader } from "./hevc-nal";

export type C2Colour = SavedVideoFormat["colour"];
export const c2ColourTuples = {
	bt709: [1, 1, 1, 0],
	hlg: [9, 18, 9, 0],
} as const satisfies Record<C2Colour, readonly [number, number, number, number]>;

export function hevcTiming(read: HevcReader) {
	const units = read.bits(32);
	const scale = read.bits(32);
	check(units > 0 && scale > 0, "HEVC timing");
	if (read.bit()) read.ue(); // POC proportional timing.
}

/** H.265 Annex E.2.2–3. One base-layer HRD record, with up to 32 CPBs per sublayer. */
export function hevcHrd(read: HevcReader, sublayers: number) {
	const nal = read.bit();
	const vcl = read.bit();
	const subPicture = (nal || vcl) && read.bit();
	if (subPicture) read.bits(19);
	if (nal || vcl) read.bits(subPicture ? 27 : 23);
	for (let layer = 0; layer < sublayers; layer++) {
		const fixed = read.bit() || read.bit();
		if (fixed) boundedUe(read, 2047, "HRD elemental duration");
		const lowDelay = !fixed && read.bit();
		const count = lowDelay ? 1 : boundedUe(read, 31, "HRD CPB count") + 1;
		check(count * (nal + vcl) * (subPicture ? 5 : 3) <= read.remaining(), "HEVC HRD ends early");
		for (let i = 0; i < nal + vcl; i++) {
			for (let j = 0; j < count; j++) {
				read.ue(); // Bit rate.
				read.ue(); // CPB size.
				if (subPicture) {
					read.ue(); // DU CPB size.
					read.ue(); // DU bit rate.
				}
				read.bit(); // Constant bit rate.
			}
		}
	}
}

/** H.265 Annex E VUI, with explicit colour and progressive square-pixel geometry. */
export function hevcVui(read: HevcReader, sublayers: number, colour: C2Colour) {
	if (read.bit()) {
		const aspect = read.bits(8);
		// 0 is unspecified, 1 is square, and extended SAR uses relatively prime terms.
		check(aspect === 0 || aspect === 1 || aspect === 255, "HEVC VUI aspect ratio");
		if (aspect === 255) {
			const width = read.bits(16);
			const height = read.bits(16);
			check(width === 1 && height === 1, "HEVC VUI aspect ratio");
		}
	}
	if (read.bit()) read.bit(); // Overscan.
	check(read.bit(), "HEVC missing VUI video signal description");
	check(read.bits(3) <= 5, "HEVC VUI video format");
	const full = read.bit();
	check(read.bit(), "HEVC missing VUI colour description");
	const tuple = [read.bits(8), read.bits(8), read.bits(8), full];
	check(
		c2ColourTuples[colour].every((value, i) => value === tuple[i]),
		"HEVC colour in SPS VUI",
	);
	if (read.bit()) {
		boundedUe(read, 5, "VUI top chroma sample location");
		boundedUe(read, 5, "VUI bottom chroma sample location");
	}
	read.bit(); // Neutral chroma.
	check(read.bit() === 0, "HEVC interlaced VUI");
	read.bit(); // Frame/field info present.
	if (read.bit()) {
		const offsets = read.ue() + read.ue() + read.ue() + read.ue();
		check(offsets === 0, "HEVC additional display crop");
	}
	if (read.bit()) {
		hevcTiming(read);
		if (read.bit()) hevcHrd(read, sublayers);
	}
	if (!read.bit()) return 0;
	read.bits(3); // Tiles, motion vectors and reference lists.
	const segmentation = boundedUe(read, 4095, "VUI spatial segmentation");
	boundedUe(read, 16, "VUI bytes per picture denominator");
	boundedUe(read, 16, "VUI bits per coding unit denominator");
	boundedUe(read, 15, "VUI horizontal motion vector length");
	boundedUe(read, 15, "VUI vertical motion vector length");
	return segmentation;
}
