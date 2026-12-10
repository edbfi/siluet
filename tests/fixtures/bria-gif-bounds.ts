import { maxLocalGifBytes } from "../../src/lib/shared/media-staging/limits";
import { gifComment, gifSubBlocks } from "./bria-gif";

export const maxGifComments = 8 * 1024 * 1024;
export const gifBoundCases = [
	{ name: "raster", width: 4000, height: 4000, comments: 1, interlaced: false },
	{ name: "comments", width: 976, height: 16_384, comments: maxGifComments, interlaced: true },
] as const;

/** A two-color GIF with the selected comment payload and a raster close to the byte ceiling.
 * Use repeated clear/literal pairs to spend bytes, then triangular runs for the compact tail. */
export function boundGif({ width, height, comments, interlaced }: (typeof gifBoundCases)[number]) {
	// Write the signature and descriptors in bytes, independent of the decoder.
	const screen = Buffer.from("47494638396100000000800000", "hex");
	screen.writeUInt16LE(width, 6);
	screen.writeUInt16LE(height, 8);
	const palette = Buffer.of(21, 32, 43, 210, 221, 232);
	const note = gifComment(Buffer.alloc(comments, 65));
	const control = Buffer.of(0x21, 0xf9, 4, 1, 0, 0, 1, 0);
	const image = Buffer.of(0x2c, 0, 0, 0, 0, 0, 0, 0, 0, interlaced ? 0x40 : 0, 2);
	image.writeUInt16LE(width, 5);
	image.writeUInt16LE(height, 7);
	const rasterBudget =
		maxLocalGifBytes -
		(screen.length + palette.length + note.length + control.length + image.length + 2);
	const dataLimit = Math.floor(rasterBudget * (255 / 256));
	const output = Buffer.alloc(dataLimit);
	let size = 0,
		accumulator = 0,
		bits = 0;
	const emit = (code: number, length: number) => {
		accumulator |= code << bits;
		bits += length;
		if (bits < 8) return;
		output[size++] = accumulator & 255;
		accumulator >>>= 8;
		bits -= 8;
		if (bits >= 8) {
			output[size++] = accumulator & 255;
			accumulator >>>= 8;
			bits -= 8;
		}
	};
	// A triangular run of 1000 covers ~500k pixels in under 1.2 KB.
	// Leave room for the compact tail, even with no clear/literal spend.
	const literalPixels = Math.floor(((dataLimit - 40 * 1024) * 4) / 3);
	let remaining = width * height;
	for (let pixel = 0; pixel < literalPixels; pixel++) {
		emit(4, 3);
		emit(0, 3);
		remaining--;
	}
	let codeBits = 3;
	while (remaining > 0) {
		emit(4, codeBits);
		codeBits = 3;
		emit(1, codeBits);
		remaining--;
		for (let length = 2; remaining >= length && length <= 1000; length++) {
			emit(length + 4, codeBits);
			remaining -= length;
			if (length + 5 === 1 << codeBits) codeBits++;
		}
	}
	emit(5, codeBits);
	if (bits) output[size++] = accumulator;
	if (size > dataLimit) throw new Error("GIF fixture exceeded its raster buffer.");
	return Buffer.concat([
		screen,
		palette,
		note,
		control,
		image,
		gifSubBlocks(output.subarray(0, size)),
		Buffer.of(0x3b),
	]);
}
