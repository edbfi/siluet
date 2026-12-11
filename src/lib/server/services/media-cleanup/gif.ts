import { createHash } from "node:crypto";
import sharp from "sharp";
import { afterGifRaster } from "../../../shared/image-studio/gif";
import { localGifLimitRefusal, maxLocalGifBytes } from "../../../shared/media-staging/limits";
import { PreparationError } from "./preparation-bytes";

const maxPixels = 16_000_000;
const maxEdge = 16_384;
const maxCommentBytes = 8 * 1024 * 1024;

export const withinGifDimensions = ({ width, height }: { width: number; height: number }) =>
	Number.isInteger(width) &&
	Number.isInteger(height) &&
	width > 0 &&
	height > 0 &&
	width <= maxEdge &&
	height <= maxEdge &&
	width * height <= maxPixels;

const reasons = {
	layout: [
		"The GIF is not a supported complete single-frame image.",
		"Export a single-frame GIF or choose a JPEG or PNG.",
	],
	application: [
		"The GIF contains an unsupported application extension.",
		"Export a single-frame GIF without application extensions such as loop settings, or choose a JPEG or PNG.",
	],
	bytes: localGifLimitRefusal,
	canvas: [
		"The GIF canvas exceeds 16 million pixels or 16,384 pixels per side.",
		"Resize the canvas and export the GIF again.",
	],
	comments: [
		"The GIF contains more than 8 MiB of comments.",
		"Remove the comments in your image editor and export the GIF again.",
	],
	verification: [
		"The GIF failed full pixel verification.",
		"Export a single-frame GIF or choose a JPEG or PNG.",
	],
} as const;

function refuse(reason: keyof typeof reasons): never {
	throw new PreparationError("declined", reasons[reason]);
}

const paletteEntries = (flags: number) => (flags & 0x80 ? 2 << (flags & 7) : 0);

function inspect(bytes: Buffer, check: () => void) {
	const version = bytes.toString("latin1", 0, 6);
	if (bytes.length < 13 || (version !== "GIF87a" && version !== "GIF89a")) refuse("layout");
	const width = bytes.readUInt16LE(6);
	const height = bytes.readUInt16LE(8);
	if (!width || !height) refuse("layout");
	if (!withinGifDimensions({ width, height })) refuse("canvas");
	// GIF89a §18 defines a nonzero pixel aspect as (value + 15) / 64.
	if (bytes[12] !== 0 && bytes[12] !== 49) refuse("layout");
	if (version === "GIF87a" && bytes[10] & 8) refuse("layout");
	const global = paletteEntries(bytes[10]);
	if (global && bytes[11] >= global) refuse("layout");
	const headerEnd = 13 + global * 3;
	// Header, control, frame and trailer are the only kept spans. Any number of
	// comments can be skipped without allocating a list of their positions.
	const kept = [bytes.subarray(0, headerEnd)];
	let commentBytes = 0;
	let control = false;
	let transparent: number | undefined;
	let image = false;
	let nextCheck = headerEnd;
	let offset = headerEnd;
	const active = () => {
		if (offset < nextCheck) return;
		check();
		nextCheck = offset + 64 * 1024;
	};
	while (offset < bytes.length) {
		active();
		const start = offset;
		const block = bytes[offset++];
		if (block === 0x3b && image && offset === bytes.length) {
			kept.push(bytes.subarray(start, offset));
			return { width, height, kept };
		}
		if (block === 0x2c && !image && offset + 9 <= bytes.length) {
			if (
				bytes.readUInt32LE(offset) !== 0 ||
				bytes.readUInt16LE(offset + 4) !== width ||
				bytes.readUInt16LE(offset + 6) !== height
			)
				refuse("layout");
			const flags = bytes[offset + 8];
			if (flags & 0x18 || (version === "GIF87a" && flags & 0x20)) refuse("layout");
			const local = paletteEntries(flags);
			const palette = local || global;
			if (!palette || (transparent !== undefined && transparent >= palette)) refuse("layout");
			const end = afterGifRaster(
				bytes,
				offset + 9 + local * 3,
				width * height,
				new Uint16Array(4096),
				{
					palette,
					check,
				},
			);
			if (end === null) refuse("layout");
			offset = end;
			image = true;
			kept.push(bytes.subarray(start, offset));
			continue;
		}
		if (block !== 0x21 || version !== "GIF89a") refuse("layout");
		const label = bytes[offset++];
		if (label === 0xff) refuse("application");
		if (label === 0xfe) {
			for (;;) {
				const size = bytes[offset++];
				if (size === undefined || offset + size > bytes.length) refuse("layout");
				if (size === 0) break;
				commentBytes += size;
				if (commentBytes > maxCommentBytes) refuse("comments");
				offset += size;
				active();
			}
			continue;
		}
		if (label !== 0xf9 || control || image || bytes[offset] !== 4 || bytes[offset + 5] !== 0)
			refuse("layout");
		const flags = bytes[offset + 1];
		if (flags & 0xe2 || ((flags >> 2) & 7) > 3) refuse("layout");
		if (flags & 1) transparent = bytes[offset + 4];
		control = true;
		offset += 6;
		kept.push(bytes.subarray(start, offset));
	}
	return refuse("layout");
}

async function rgbaDigest(input: Buffer, width: number, height: number, signal: AbortSignal) {
	signal.throwIfAborted();
	let warned = false;
	try {
		const gif = sharp(input, {
			limitInputPixels: maxPixels,
			failOn: "warning",
			sequentialRead: true,
		});
		gif.on("warning", () => {
			warned = true;
		});
		const { data, info } = await gif
			.timeout({ seconds: 30 })
			.toColourspace("srgb")
			.ensureAlpha()
			.raw()
			.toBuffer({ resolveWithObject: true });
		signal.throwIfAborted();
		if (warned || info.width !== width || info.height !== height || info.channels !== 4)
			refuse("verification");
		return createHash("sha256").update(data).digest("hex");
	} catch (error) {
		signal.throwIfAborted();
		if (error instanceof PreparationError) throw error;
		return refuse("verification");
	}
}

export async function prepareGif(
	input: Uint8Array,
	{ clean, signal, check }: { clean: boolean; signal: AbortSignal; check: () => void },
) {
	check();
	signal.throwIfAborted();
	if (input.byteLength > maxLocalGifBytes) refuse("bytes");
	const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
	const { width, height, kept } = inspect(bytes, check);
	const samples = await rgbaDigest(bytes, width, height, signal);
	check();
	const size = kept.reduce((total, span) => total + span.length, 0);
	const copy = clean && size < bytes.length ? Buffer.concat(kept, size) : bytes;
	if (copy !== bytes && (await rgbaDigest(copy, width, height, signal)) !== samples)
		refuse("verification");
	return {
		bytes: copy,
		transform: clean ? ("none" as const) : ("original" as const),
		rotated: false,
		width,
		height,
	};
}
