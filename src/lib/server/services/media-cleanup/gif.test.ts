import { expect, test } from "bun:test";
import {
	briaGif,
	gifComment,
	gifForReview,
	gifMarker,
} from "../../../../../tests/fixtures/bria-gif";
import { maxLocalGifBytes } from "../../../shared/media-staging/limits";
import { prepareGif } from "./gif";

const check = () => {};
const signal = new AbortController().signal;
const tooManyComments = briaGif({ extensions: [gifComment(Buffer.alloc(8 * 1024 * 1024 + 1))] });
const tooManyBytes = Buffer.alloc(maxLocalGifBytes + 1);
const oversizedCanvas = briaGif();
oversizedCanvas.writeUInt16LE(4001, 6);
oversizedCanvas.writeUInt16LE(4000, 8);
const overlongSide = briaGif();
overlongSide.writeUInt16LE(16_385, 6);
const emptyCanvas = briaGif();
emptyCanvas.writeUInt16LE(0, 6);
for (const clean of [true, false]) {
	const mode = clean ? "cleaned" : "original";
	test(`single-frame GIF uses the supplied palette and stages exact ${mode} bytes`, async () => {
		const { original, cleaned } = gifForReview();
		const prepared = await prepareGif(original, { clean, signal, check });
		expect(prepared).toEqual({
			width: 2,
			height: 1,
			bytes: clean ? cleaned : original,
			transform: clean ? "none" : "original",
			rotated: false,
		});
		const local = briaGif({ global: false, local: true, interlaced: true, aspect: 49 });
		expect((await prepareGif(local, { clean, signal, check })).bytes).toEqual(local);
		const before = gifComment(Buffer.of(0x21, 0x3b));
		const after = gifComment(Buffer.from(gifMarker));
		const withComments = briaGif({
			extensions: [before, before],
			after: [after, after],
			transparent: true,
		});
		expect((await prepareGif(withComments, { clean, signal, check })).bytes).toEqual(
			clean ? cleaned : withComments,
		);
	});

	test.each([
		["palette-less", briaGif({ global: false })],
		["palette index outside supplied table", briaGif({ raster: Buffer.of(3, 2, 0x48, 0x90, 0) })],
		["unknown extension", briaGif({ extensions: [gifComment(Buffer.from(gifMarker), 0xee)] })],
		["empty canvas", emptyCanvas],
		["multiframe", briaGif({ extraImage: true })],
		["subrect", briaGif({ imageWidth: 1, left: 1 })],
		["non-square pixels", briaGif({ aspect: 48 })],
		["invalid LZW minimum", briaGif({ raster: Buffer.of(1, 2, 0x44, 0x0a, 0) })],
		["short LZW", briaGif({ raster: Buffer.of(2, 2, 0x44, 0x01, 0) })],
		["excess LZW", briaGif({ raster: Buffer.of(2, 2, 0x44, 0x54, 0) })],
		["nonzero padding", briaGif({ raster: Buffer.of(2, 2, 0x44, 0x8a, 0) })],
		["extra bytes in final sub-block", briaGif({ raster: Buffer.of(2, 3, 0x44, 0x0a, 0, 0) })],
		["extra sub-block", briaGif({ raster: Buffer.of(2, 2, 0x44, 0x0a, 1, 0, 0) })],
		["missing end code", briaGif({ raster: Buffer.of(2, 1, 0x44, 0) })],
		["late clear code", briaGif({ raster: Buffer.of(2, 2, 0x44, 0x58, 0) })],
		["trailer missing", briaGif().subarray(0, -1)],
		["trailing bytes", Buffer.concat([briaGif(), Buffer.of(0)])],
		["user input", briaGif({ extensions: [Buffer.of(0x21, 0xf9, 4, 2, 0, 0, 0, 0)] })],
		["undefined disposal", briaGif({ extensions: [Buffer.of(0x21, 0xf9, 4, 16, 0, 0, 0, 0)] })],
		[
			"transparency outside palette",
			briaGif({ extensions: [Buffer.of(0x21, 0xf9, 4, 1, 0, 0, 4, 0)] }),
		],
		[
			"second graphic control",
			briaGif({ extensions: [Buffer.of(0x21, 0xf9, 4, 0, 0, 0, 0, 0)], transparent: true }),
		],
		["graphic control after frame", briaGif({ after: [Buffer.of(0x21, 0xf9, 4, 0, 0, 0, 0, 0)] })],
	])(`refuses %s in ${mode} mode`, async (_name, source) => {
		await expect(prepareGif(source, { clean, signal, check })).rejects.toMatchObject({
			code: "declined",
		});
	});

	test.each([
		[
			"application extension",
			briaGif({ extensions: [gifComment(Buffer.from("NETSCAPE2.0"), 0xff)] }),
			"application extension",
			"without application extensions",
		],
		["too many comment bytes", tooManyComments, "8 MiB", "Remove the comments"],
		["too many encoded bytes", tooManyBytes, "10 MB", "Export a smaller single-frame GIF"],
		["too many canvas pixels", oversizedCanvas, "16 million pixels", "Resize the canvas"],
		["overlong canvas side", overlongSide, "16,384 pixels per side", "Resize the canvas"],
	])(`explains why it refuses %s in ${mode} mode`, async (_name, source, reason, advice) => {
		await expect(prepareGif(source, { clean, signal, check })).rejects.toMatchObject({
			code: "declined",
			message: expect.stringContaining(reason),
			advice: expect.stringContaining(advice),
		});
	});
}
