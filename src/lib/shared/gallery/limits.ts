// Gallery's image limits (catalog engine spec, "Gallery size limits"; D5). The verifier, the
// download, the browser's per-image read limit and Review's statement all read them here, so
// the stated "N megapixels" cannot drift from what Save accepts.

const MiB = 1024 * 1024;
export const thumbnailByteLimit = 256 * 1024;
// The profiles below are built from these plain values: an object or a property read at module
// level stays in the browser bundle even where nothing reads it.
const pixels = 20_000_000;
const edge = 16_384;
const bytes = 80 * MiB;
const verificationPixels = 25_000_000;
const headersMs = 30_000;
const largePngPixels = 67_108_864;
const largePngVerificationPixels = 83_886_080;
const largeBytes = 257 * MiB;
const largeTotalMs = 241_000;
/** Three times the slowest 8K verification on the recorded CI runners (budget-figures.json). */
const largeVerifySeconds = 13;

export const galleryImageLimits = {
	/** The most pixels a saved image may have, inclusive. */
	pixels,
	/** The longest edge a saved image may have, inclusive. */
	edge,
	/**
	 * The largest encoded image Gallery downloads, saves and reads back. No provider documents
	 * one; a stored 8-bit RGBA PNG at 20 MP measures 80,131,293 bytes.
	 */
	bytes,
} as const;

/**
 * The largest encoded image any profile saves: the 8K profile's 257 MiB. The browser reads a
 * saved image without its job, so it allows this much for every image.
 */
export const largestImageBytes = largeBytes;

/** Gallery's pixel limit in megapixels, as Review states it. */
export const galleryMegapixels = pixels / 1_000_000;

/** Every bound one save runs under, by format where PNG may differ from JPEG and WebP. */
export type GalleryProfile = {
	/** The most pixels a saved JPEG or WebP may have, inclusive. */
	readonly pixels: number;
	/** A complete JPEG or WebP up to this many pixels is held as unsupported; beyond, it fails. */
	readonly verificationPixels: number;
	/** The most pixels a saved PNG may have, inclusive. */
	readonly pngPixels: number;
	/** A complete PNG up to this many pixels is held as unsupported; beyond, it fails. */
	readonly pngVerificationPixels: number;
	readonly edge: number;
	/** The largest encoded file the transfer reads. */
	readonly bytes: number;
	/** Time to response headers, then to the whole body, from the transfer's start. */
	readonly headersMs: number;
	readonly totalMs: number;
	/** libvips' timeout for the full decode. */
	readonly verifySeconds: number;
};

/** G13's limits, for every job but the 8K profile's. */
export const standardProfile: GalleryProfile = {
	pixels,
	// 1.25 × the saved pixels, so a complete image just over the limit is held, not retried.
	verificationPixels,
	pngPixels: pixels,
	pngVerificationPixels: verificationPixels,
	edge,
	bytes,
	// 75 s keeps the floor of 32 MiB in 30 s at 80 MiB.
	headersMs,
	totalMs: 75_000,
	verifySeconds: 5,
};

/**
 * G13b's 8K profile. Poyo.ai's Kling Image 4.0 page documents "8K is 8192x8192 at 1:1" and "PNG
 * output.", so PNG rises to 8192² (classified up to 1.25 ×), while JPEG and WebP keep 20 MP. The
 * bytes are a stored 8-bit RGBA PNG at 8192² (268,877,985 B), rounded up to 257 MiB, and the
 * deadline keeps the floor of 32 MiB in 30 s: ⌈257 MiB ÷ (32 MiB/30 s)⌉ is 240,938 ms.
 */
export const largeImageLimits = {
	pngPixels: largePngPixels,
	pngVerificationPixels: largePngVerificationPixels,
	bytes: largeBytes,
	totalMs: largeTotalMs,
	verifySeconds: largeVerifySeconds,
} as const;

export const largeProfile: GalleryProfile = {
	pixels,
	verificationPixels,
	pngPixels: largePngPixels,
	pngVerificationPixels: largePngVerificationPixels,
	edge,
	bytes: largeBytes,
	headersMs,
	totalMs: largeTotalMs,
	verifySeconds: largeVerifySeconds,
};

/** The jobs that save on the 8K profile, by provider, model and operation. */
export const largeImageKeys = [
	{ provider: "poyo", model: "kling-4.0-image", operation: "text-to-image" },
	{ provider: "poyo", model: "kling-4.0-image", operation: "reference-image-edit" },
	// The series, at every tier (multi-output image sets spec, S9).
	{ provider: "poyo", model: "kling-4.0-image", operation: "sequential-image-set" },
] as const;

/** Whether a job saves on the 8K profile; a job without an operation does not. */
const savesLarge = (provider: string, model: string, operation: string | null) =>
	largeImageKeys.some(
		(key) => key.provider === provider && key.model === model && key.operation === operation,
	);

/** The profile a job saves on; a job without an operation takes the standard one. */
export function galleryProfile(
	provider: string,
	model: string,
	operation: string | null,
): GalleryProfile {
	return savesLarge(provider, model, operation) ? largeProfile : standardProfile;
}

/** The pixel limits Review states: JPEG and WebP, and PNG. */
export type StatedPixels = Pick<GalleryProfile, "pixels" | "pngPixels">;

/** The 8K profile's pixel limits, as Review states them. */
export const largeStatedPixels: StatedPixels = { pixels, pngPixels: largePngPixels };

/**
 * The pixel limits of the profile a job saves on, as Review states them. The browser reads only
 * these, so the profiles' other bounds stay out of its bundle.
 */
export function statedPixels(
	provider: string,
	model: string,
	operation: string | null,
): StatedPixels {
	return savesLarge(provider, model, operation) ? largeStatedPixels : { pixels, pngPixels: pixels };
}

/** The most bytes one image of a job's profile transfers, in MiB, as Review states it. */
export function statedMiB(provider: string, model: string, operation: string | null) {
	return (savesLarge(provider, model, operation) ? largeBytes : bytes) / MiB;
}

/** The name of the profile a job saves on, as a set records it. */
export function profileNameOf(provider: string, model: string, operation: string | null) {
	return savesLarge(provider, model, operation) ? ("8k" as const) : ("standard" as const);
}

/** A set's stored profile name and its bounds; the name is what the database records. */
export function namedProfile(name: "standard" | "8k"): GalleryProfile {
	return name === "8k" ? largeProfile : standardProfile;
}
