import { createHash } from "node:crypto";
import sharp from "sharp";
import {
	type qwenWebpProfile,
	withinQwenWebpDimensions,
} from "../../../shared/image-studio/local-webp";
import { maxLocalWebpBytes } from "../../../shared/media-staging/limits";
import { type Chunk, walkWebp } from "../image-media/webp-container";
import { checkIccProfile } from "./icc-profile";
import { checkDensity } from "./jpeg-density";
import { JpegCleanupError } from "./jpeg-errors";
import { inspectExif } from "./jpeg-exif";
import { checkXmpColor, inspectXmp, readXmpDensity } from "./jpeg-xmp";
import { PreparationError } from "./preparation-bytes";
import { isC2paStore } from "./webp-c2pa";

const maxPixels = 16_000_000;
const maxEdge = 16_384;
export const withinWebpDimensions = ({ width, height }: { width: number; height: number }) =>
	Number.isInteger(width) &&
	Number.isInteger(height) &&
	width > 0 &&
	height > 0 &&
	width <= maxEdge &&
	height <= maxEdge &&
	width * height <= maxPixels;
const maxMetadata = 8 * 1024 * 1024;
const maxProfile = 1024 * 1024;
const advice = "Export a still SDR WebP or choose a JPEG or PNG.";
const reasons = {
	layout: "The WebP has an unsupported or incomplete still image layout.",
	limit: "The WebP exceeds local preparation limits.",
	orientation: "The WebP has unsupported or ambiguous orientation.",
	aspect: "The WebP pixel aspect ratio cannot be preserved safely.",
	color: "The WebP color declaration cannot be preserved safely.",
	hdr: "The WebP declares HDR or a gain map.",
	metadata: "The WebP contains unreadable or unsupported metadata.",
	verification: "The prepared WebP failed verification.",
} as const;

function refuse(reason: keyof typeof reasons): never {
	throw new PreparationError("declined", [reasons[reason], advice]);
}

function inspectMetadata(bytes: Buffer, chunks: readonly Chunk[]) {
	const metadata = chunks.filter(({ type }) => ["EXIF", "XMP ", "ICCP", "C2PA"].includes(type));
	if (metadata.reduce((total, { size }) => total + size, 0) > maxMetadata) refuse("limit");
	const chunk = (type: string) => {
		const part = metadata.find((entry) => entry.type === type);
		return part && bytes.subarray(part.start, part.start + part.size);
	};
	const icc = chunk("ICCP");
	const c2pa = chunk("C2PA");
	if ((icc && icc.length > maxProfile) || (c2pa && c2pa.length > maxProfile)) refuse("limit");
	if (c2pa && !isC2paStore(c2pa)) refuse("metadata");

	const exifBytes = chunk("EXIF");
	const xmpBytes = chunk("XMP ");
	try {
		const exif =
			exifBytes &&
			inspectExif(
				exifBytes.toString("latin1", 0, 6) === "Exif\0\0" ? exifBytes.subarray(6) : exifBytes,
			);
		const xmp = xmpBytes ? inspectXmp(xmpBytes, { pixelAspect: true }) : new Map();
		if (xmp.has("HasExtendedXMP")) refuse("metadata");
		const orientation = xmp.get("Orientation");
		if (
			(exif?.orientation !== undefined && exif.orientation !== 1) ||
			(orientation !== undefined && !/^\+?0*1$/.test(orientation))
		)
			refuse("orientation");

		const ratio = xmp.get("PixelAspectRatio");
		if (ratio !== undefined && !/^(?:\+?0*1(?:\.0+)?|1[:/]1)$/.test(ratio)) refuse("aspect");
		const xmpDensity = readXmpDensity(xmp);
		const densities = [exif?.density, xmpDensity].filter((value) => value !== undefined);
		checkDensity(undefined, densities);

		const identity = icc && checkIccProfile(icc, false, refuse);
		if (exif?.uncalibrated || /^\+?0*65535$/.test(xmp.get("ColorSpace") ?? "")) refuse("color");
		checkXmpColor(xmp, identity, exif);
	} catch (error) {
		if (error instanceof JpegCleanupError) {
			const code = error.code;
			if (code === "orientation" || code === "color" || code === "aspect" || code === "hdr") {
				refuse(code);
			}
			refuse("metadata");
		}
		throw error;
	}
}

function withoutMetadata(bytes: Buffer, chunks: readonly Chunk[]) {
	const kept = chunks.filter(({ type }) => type !== "EXIF" && type !== "XMP " && type !== "C2PA");
	if (kept.length === chunks.length) return bytes;
	const output = Buffer.allocUnsafe(
		12 + kept.reduce((size, chunk) => size + 8 + chunk.size + (chunk.size & 1), 0),
	);
	bytes.copy(output, 0, 0, 12);
	output.writeUInt32LE(output.length - 8, 4);
	let offset = 12;
	for (const { type, start, size } of kept) {
		const end = start + size + (size & 1);
		bytes.copy(output, offset, start - 8, end);
		if (type === "VP8X") output[offset + 8] &= ~0x0c;
		offset += end - start + 8;
	}
	return output;
}

async function sampleDigest(bytes: Buffer, width: number, height: number, signal: AbortSignal) {
	signal.throwIfAborted();
	let warned = false;
	try {
		const image = sharp(bytes, {
			limitInputPixels: maxPixels,
			failOn: "warning",
			ignoreIcc: true,
			sequentialRead: true,
		});
		image.on("warning", () => {
			warned = true;
		});
		const { data, info } = await image
			.timeout({ seconds: 30 })
			.toColourspace("srgb")
			.ensureAlpha()
			.raw()
			.toBuffer({ resolveWithObject: true });
		signal.throwIfAborted();
		if (warned || info.width !== width || info.height !== height || info.channels !== 4) {
			refuse("verification");
		}
		// Compare full sample digests so its RGBA buffer can be released before the next decode.
		return createHash("sha256").update(data).digest("hex");
	} catch (error) {
		signal.throwIfAborted();
		if (error instanceof PreparationError) throw error;
		return refuse("verification");
	}
}

export async function prepareWebp(
	input: Uint8Array,
	{
		clean,
		signal,
		profile,
	}: { clean: boolean; signal: AbortSignal; profile?: typeof qwenWebpProfile },
) {
	signal.throwIfAborted();
	if (input.byteLength > maxLocalWebpBytes) refuse("limit");
	const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
	const container = walkWebp(bytes, { terminalC2pa: true });
	if (container.kind !== "still") return refuse("layout");
	const { width, height, chunks } = container;
	if (!withinWebpDimensions({ width, height })) refuse("limit");
	if (profile && !withinQwenWebpDimensions({ width, height }))
		throw new PreparationError("declined", [
			"Qwen Image 3.0 requires 384–3,072 pixels per side.",
			advice,
		]);
	inspectMetadata(bytes, chunks);
	const samples = await sampleDigest(bytes, width, height, signal);
	const copy = clean ? withoutMetadata(bytes, chunks) : bytes;
	if (copy !== bytes && (await sampleDigest(copy, width, height, signal)) !== samples) {
		refuse("verification");
	}
	return {
		bytes: copy,
		transform: clean ? ("none" as const) : ("original" as const),
		rotated: false,
		width,
		height,
	};
}
