import { crc32 } from "node:zlib";
import sharp from "sharp";
import { type GalleryProfile, standardProfile } from "../../../shared/gallery/limits";
import { hasCompleteGifStream } from "../../../shared/image-studio/gif";
import { walkWebp } from "../image-media/webp-container";
import { checkPngExif } from "../media-cleanup/png-metadata";

// libvips' operation cache would keep decoded results between downloads. The setting is
// process-wide, as in media-cleanup/preparation.ts; this keeps it off even when Gallery loads first.
// https://sharp.pixelplumbing.com/api-utility/#cache
sharp.cache(false);

// Allow a bounded decode beyond the publication profile to classify complete results: a
// complete image up to 1.25 × Gallery's pixels is held as unsupported rather than retried.
export const verificationPixels = standardProfile.verificationPixels;
const verificationEdge = 32_768;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const invalid = () => new Error("The result is not a complete supported image.");

type PositionedRaster = {
	mime: "image/png" | "image/jpeg";
	transparent: boolean;
};

// A short transfer must remain retryable even if its headers already rule out Save.
function upright(data: Buffer) {
	try {
		checkPngExif(data);
		return true;
	} catch {
		return false;
	}
}

function completePng(bytes: Buffer, positioned: boolean) {
	let exif = false;
	let hasPixels = false;
	let unsupported = false;
	for (let offset = 8; offset + 12 <= bytes.length; ) {
		const size = bytes.readUInt32BE(offset);
		const end = offset + 8 + size;
		if (end + 4 > bytes.length) return false;
		if (crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) return false;
		const type = bytes.toString("latin1", offset + 4, offset + 8);
		// The decoder verifies a single canvas. Do not publish unchecked animation frames.
		if (type === "acTL" || type === "fcTL" || type === "fdAT") unsupported = true;
		if (type === "IDAT" && size > 0) hasPixels = true;
		if (positioned && type === "eXIf") {
			unsupported ||= hasPixels || exif || !upright(bytes.subarray(offset + 8, end));
			exif = true;
		}
		if (type === "IEND") {
			if (!hasPixels || size !== 0 || end + 4 !== bytes.length) return false;
			if (unsupported && !positioned) throw new ImageVerificationLimit("profile");
			if (unsupported) throw new UnsupportedGalleryImage();
			return true;
		}
		offset = end + 4;
	}
	return false;
}

// libjpeg finishes at the first EOI. Walk length-delimited headers and escaped
// scan data so a second, unchecked image cannot follow the verified pixels.
export function completeJpeg(bytes: Buffer, positioned: boolean) {
	let exif = false;
	let unsupported = false;
	if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return false;
	let offset = 2;
	let inScan = false;
	let scanHasData = false;
	let sawScan = false;
	while (offset < bytes.length) {
		if (inScan) {
			const markerOffset = bytes.indexOf(0xff, offset);
			if (markerOffset > offset) scanHasData = true;
			offset = markerOffset;
		}
		if (offset < 0 || bytes[offset] !== 0xff) return false;
		while (bytes[offset] === 0xff) offset++;
		const marker = bytes[offset++];
		if (inScan && marker === 0) {
			scanHasData = true;
			continue;
		}
		if (inScan && marker >= 0xd0 && marker <= 0xd7) continue;
		if (inScan && !scanHasData) return false;
		if (marker === 0xd9) {
			if (!sawScan || offset !== bytes.length) return false;
			if (unsupported) throw new UnsupportedGalleryImage();
			return true;
		}
		if (marker === 0x01) continue;
		if (offset + 2 > bytes.length) return false;
		const size = bytes.readUInt16BE(offset);
		if (size < 2 || offset + size > bytes.length) return false;
		if (
			positioned &&
			marker === 0xe1 &&
			bytes.toString("latin1", offset + 2, offset + 6) === "Exif"
		) {
			unsupported ||=
				exif ||
				size < 8 ||
				bytes.readUInt16BE(offset + 6) !== 0 ||
				!upright(bytes.subarray(offset + 8, offset + size));
			exif = true;
		}
		offset += size;
		inScan = marker === 0xda;
		if (inScan) sawScan = true;
		scanHasData = false;
	}
	return false;
}

// ISO base media boxes can use a 64-bit size, or span the remainder of the file.
function completeHeifBoxes(bytes: Buffer) {
	let offset = 0;
	while (offset < bytes.length) {
		const remaining = bytes.length - offset;
		if (remaining < 8) return false;
		let size = bytes.readUInt32BE(offset);
		let header = bytes.toString("latin1", offset + 4, offset + 8) === "uuid" ? 24 : 8;
		if (size === 0) return remaining >= header;
		if (size === 1) {
			header += 8;
			if (remaining < header) return false;
			const extended = bytes.readBigUInt64BE(offset + 8);
			if (extended > BigInt(remaining)) return false;
			size = Number(extended);
		}
		if (size < header || size > remaining) return false;
		offset += size;
	}
	return true;
}

const galleryMime = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" } as const;

export class UnsupportedGalleryImage extends Error {
	readonly reason = "unsupported-image" as const;

	constructor() {
		super("unsupported-image");
	}
}

/** A complete image in a type Gallery never saves: GIF, HEIF or TIFF. */
export class UnsupportedGalleryFormat extends UnsupportedGalleryImage {}
export class UnsupportedGalleryDimensions extends UnsupportedGalleryImage {}

/** Original capture can retain these files. Legacy Save keeps its retrieval outcome. */
export class ImageVerificationLimit extends Error {
	constructor(readonly limit: "profile" | "dimensions") {
		super("The image exceeds the verification profile.");
	}
}

/**
 * The decoder warned on a complete file: another download of it decodes the same way. A set
 * refuses the member; a single image keeps its retrieval outcome, so it carries no hold reason.
 */
export class DamagedGalleryImage extends Error {
	constructor() {
		super("The result is not a complete supported image.");
	}
}

type RasterFormat = "png" | "jpeg" | "webp" | "gif" | "heif" | "tiff";

// Restrict decoder selection to raster containers. A failed download can contain
// arbitrary bytes (including an HTML error page) instead of the result image.
// A complete WebP outside the still profile is held here, before any decode; a still one
// carries its image chunk's size for the decoder to match.
function rasterFormat(
	bytes: Buffer,
	positioned: boolean,
): { format: RasterFormat; width?: number; height?: number } | null {
	const format = (name: RasterFormat) => ({ format: name });
	if (bytes.subarray(0, 8).equals(pngSignature))
		return completePng(bytes, positioned) ? format("png") : null;
	if (completeJpeg(bytes, positioned)) return format("jpeg");
	const tag = (offset: number, length: number) => bytes.toString("latin1", offset, offset + length);
	if (tag(0, 4) === "RIFF" && tag(8, 4) === "WEBP") {
		const container = walkWebp(bytes);
		if (container.kind === "refused") throw new UnsupportedGalleryImage();
		if (container.kind === "incomplete") return null;
		return { format: "webp", width: container.width, height: container.height };
	}
	if (["GIF87a", "GIF89a"].includes(tag(0, 6)) && hasCompleteGifStream(bytes)) return format("gif");
	if (tag(4, 4) === "ftyp" && ["avif", "avis", "heic", "mif1"].includes(tag(8, 4)))
		return completeHeifBoxes(bytes) ? format("heif") : null;
	if (["49492a00", "4d4d002a"].includes(bytes.toString("hex", 0, 4))) return format("tiff");
	return null;
}

/** Verify every pixel within `profile`, whose PNG bounds may exceed JPEG's and WebP's. */
export function verifyImage(bytes: Buffer, profile: GalleryProfile = standardProfile) {
	return verifyRaster(bytes, profile);
}

/** A positioned base must match Review, and every layer must carry transparency. */
export function verifyPositionedImage(
	bytes: Buffer,
	mime: PositionedRaster["mime"],
	transparent: boolean,
) {
	return verifyRaster(bytes, standardProfile, { mime, transparent });
}

async function verifyRaster(bytes: Buffer, profile: GalleryProfile, positioned?: PositionedRaster) {
	const raster = rasterFormat(bytes, positioned !== undefined);
	if (!raster) throw invalid();
	const expected = raster.format;
	const galleryFormat = expected === "png" || expected === "jpeg" || expected === "webp";
	const png = expected === "png";
	const maxPixels = png ? profile.pngPixels : profile.pixels;

	// Some libjpeg warnings are emitted even when toBuffer() resolves.
	// https://sharp.pixelplumbing.com/api-constructor/
	// sharp enforces the timeout in its pipeline (toBuffer) only, so every full decode
	// goes through toBuffer; metadata() reads headers alone.
	// https://sharp.pixelplumbing.com/api-output/#timeout
	const decoder = sharp(bytes, {
		limitInputPixels: png ? profile.pngVerificationPixels : profile.verificationPixels,
		failOn: "warning",
		animated: !galleryFormat,
	}).timeout({ seconds: profile.verifySeconds });
	let warned = false;
	decoder.on("warning", () => {
		warned = true;
	});
	// failOn rejects a decode the decoder warned on; the warning still classifies it.
	const decoded = <T>(work: Promise<T>) =>
		work.catch((error: unknown) => {
			if (warned) throw new DamagedGalleryImage();
			throw error;
		});
	const {
		format,
		width,
		height,
		pages = 1,
		hasAlpha,
		orientation,
	} = await decoded(decoder.metadata()).catch((error: unknown) => {
		// Sharp applies limitInputPixels when opening a header, even for metadata alone.
		// The container walk above already checked for a complete file before we opened it.
		if (positioned && error instanceof Error && error.message === "Input image exceeds pixel limit")
			throw new UnsupportedGalleryDimensions();
		throw error;
	});
	if (warned) throw new DamagedGalleryImage();
	if (format !== expected) throw invalid();
	const fitsProfile =
		width <= profile.edge && height <= profile.edge && width * height <= maxPixels;
	if (positioned && !fitsProfile) throw new UnsupportedGalleryDimensions();
	if (width > verificationEdge || height > verificationEdge)
		throw new ImageVerificationLimit("dimensions");
	// The decoder must agree with a still WebP's image chunk.
	if (raster.width !== undefined && (width !== raster.width || height !== raster.height))
		throw invalid();
	// Gallery saves one still canvas; the WebP walk already refused animation chunks.
	if (galleryFormat && pages > 1) throw new UnsupportedGalleryImage();
	// Read every pixel for decoder errors, keeping one byte a pixel of output whatever the
	// image's bit depth and channels.
	await decoded(decoder.extractChannel(0).raw({ depth: "uchar" }).toBuffer());
	if (warned) throw new DamagedGalleryImage();
	if (!galleryFormat) throw new UnsupportedGalleryFormat();
	if (!fitsProfile) throw new UnsupportedGalleryDimensions();
	const mime = galleryMime[expected];
	if (
		positioned &&
		(mime !== positioned.mime ||
			(positioned.transparent && !hasAlpha) ||
			(orientation !== undefined && orientation !== 1))
	)
		throw new UnsupportedGalleryImage();
	return { mime, width, height };
}
