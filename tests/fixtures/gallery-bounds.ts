import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import sharp from "sharp";

// Gallery images at G13's and G13b's bounds (catalog engine spec, "Gallery size limits"), generated with
// sharp into a private temporary directory and never committed. Seeded xorshift noise is the
// worst case for each encoder; the low-entropy fixtures stay small enough to reach verification.
// Generation takes several seconds, so a caller's hooks and tests pass an explicit timeout.

const MiB = 1024 * 1024;

/** The bounds G13 sets: 20 MP saves, up to 25 MP is classified, and 80 MiB is read. */
export const g13Bounds = {
	pixels: 20_000_000,
	verificationPixels: 25_000_000,
	bytes: 80 * MiB,
} as const;

/**
 * The bounds G13b's 8K profile sets on Poyo.ai `kling-4.0-image`: an 8192² PNG saves, a PNG up
 * to 10240×8192 is classified, and 257 MiB (a stored 8-bit RGBA PNG at 8192², padded) is read.
 */
export const g13bBounds = {
	pngPixels: 67_108_864,
	pngVerificationPixels: 83_886_080,
	bytes: 257 * MiB,
} as const;

/** Seeded xorshift32 bytes, each masked to `mask` (255 for full noise). */
export function noise(length: number, seed: number, mask = 255) {
	const bytes = new Uint8Array(length);
	let x = seed >>> 0 || 1;
	for (let i = 0; i < length; i++) {
		x ^= x << 13;
		x >>>= 0;
		x ^= x >>> 17;
		x ^= x << 5;
		x >>>= 0;
		bytes[i] = x & mask;
	}
	return bytes;
}

const raw = (width: number, height: number, channels: 1 | 3 | 4, seed: number, mask = 255) =>
	sharp(noise(width * height * channels, seed, mask), { raw: { width, height, channels } });

export const noiseJpeg = (width: number, height: number) =>
	raw(width, height, 3, 2).jpeg({ quality: 100, chromaSubsampling: "4:4:4" }).toBuffer();

// Two bits of noise per channel, deflated fast: within the encoded bound, unlike full noise.
const lowEntropyPng = (width: number, height: number, seed: number) =>
	raw(width, height, 3, seed, 3).png({ compressionLevel: 1 }).toBuffer();

// Low-entropy JPEG and WebP, for the formats that keep 20 MP on the 8K profile.
const lowEntropyJpeg = (width: number, height: number, seed: number) =>
	raw(width, height, 3, seed, 3).jpeg({ quality: 90 }).toBuffer();

/** Two bits of noise in one byte of 64: lossless WebP encodes dense noise slowly. */
function lowEntropyWebp(width: number, height: number, seed: number) {
	const bytes = noise(width * height * 3, seed, 3);
	for (let i = 0; i < bytes.length; i++) if (i % 64) bytes[i] = 0;
	return sharp(bytes, { raw: { width, height, channels: 3 } })
		.webp({ lossless: true, effort: 0 })
		.toBuffer();
}

/** A compressible 16-bit gradient; RGBA adds an alpha ramp, and `interlace` writes Adam7. */
function gradient16(width: number, height: number, channels: 3 | 4 = 3, interlace = false) {
	const pixels = new Uint16Array(width * height * channels);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * channels;
			pixels[i] = (x * 13 + (y & 255)) & 0xffff;
			pixels[i + 1] = (y * 16) & 0xffff;
			pixels[i + 2] = (x * y) & 0xffff;
			if (channels === 4) pixels[i + 3] = (0xffff - x * 4) & 0xffff;
		}
	return sharp(pixels, { raw: { width, height, channels } })
		.toColourspace("rgb16")
		.png({ adaptiveFiltering: true, progressive: interlace })
		.toBuffer();
}

/** `png` with a private ancillary `siLu` chunk after `IHDR`, so the file is `size` bytes. */
export function padPng(png: Buffer, size: number) {
	const ihdrEnd = 8 + 8 + png.readUInt32BE(8) + 4;
	const padding = size - png.length - 12;
	if (padding < 0) throw new Error("The PNG is already larger than the padded size.");
	const crcOffset = ihdrEnd + 8 + padding;
	const result = Buffer.alloc(size);
	png.copy(result, 0, 0, ihdrEnd);
	result.writeUInt32BE(padding, ihdrEnd);
	result.write("siLu", ihdrEnd + 4, "latin1");
	result.fill(0x53, ihdrEnd + 8, crcOffset);
	result.writeUInt32BE(crc32(result.subarray(ihdrEnd + 4, crcOffset)), crcOffset);
	png.copy(result, crcOffset + 4, ihdrEnd);
	return result;
}

type Spec = {
	width: number;
	height: number;
	mime: "image/png" | "image/jpeg" | "image/webp";
	make: () => Promise<Buffer>;
};

const paddedBase = () => lowEntropyPng(1000, 1000, 11);

const specs = {
	/** 5000×4000 stored 8-bit RGBA PNG: the encoded-size basis for 80 MiB. */
	png20: {
		width: 5000,
		height: 4000,
		mime: "image/png",
		make: () =>
			raw(5000, 4000, 4, 1).png({ compressionLevel: 0, adaptiveFiltering: false }).toBuffer(),
	},
	/** 5000×4000 q100 4:4:4 JPEG. */
	jpeg20: {
		width: 5000,
		height: 4000,
		mime: "image/jpeg",
		make: () => noiseJpeg(5000, 4000),
	},
	/** 5000×4000 lossless RGBA WebP, the costliest decode. */
	webp20: {
		width: 5000,
		height: 4000,
		mime: "image/webp",
		make: () => raw(5000, 4000, 4, 3).webp({ lossless: true, effort: 0 }).toBuffer(),
	},
	/** 5000×4000 compressible 16-bit RGB PNG. */
	png16: { width: 5000, height: 4000, mime: "image/png", make: () => gradient16(5000, 4000) },
	/** `flux-3-klein` `4K`: a 4096 px long edge at 1:1. */
	flux4k: {
		width: 4096,
		height: 4096,
		mime: "image/png",
		make: () => lowEntropyPng(4096, 4096, 4),
	},
	/** Exactly the encoded bound. */
	encodedBound: {
		width: 1000,
		height: 1000,
		mime: "image/png",
		make: async () => padPng(await paddedBase(), g13Bounds.bytes),
	},
	/** One byte over the encoded bound. */
	overEncoded: {
		width: 1000,
		height: 1000,
		mime: "image/png",
		make: async () => padPng(await paddedBase(), g13Bounds.bytes + 1),
	},
	/** One row over 20 MP. */
	over20: {
		width: 5000,
		height: 4001,
		mime: "image/png",
		make: () => lowEntropyPng(5000, 4001, 5),
	},
	/** Exactly the 25 MP classification bound. */
	verification25: {
		width: 5000,
		height: 5000,
		mime: "image/png",
		make: () => lowEntropyPng(5000, 5000, 6),
	},
	/** One row over the classification bound. */
	over25: {
		width: 5000,
		height: 5001,
		mime: "image/png",
		make: () => lowEntropyPng(5000, 5001, 7),
	},
	/** 16 MP, within today's 32 MiB. */
	current: {
		width: 4000,
		height: 4000,
		mime: "image/png",
		make: () => lowEntropyPng(4000, 4000, 8),
	},
	/** 8192² stored 8-bit RGBA noise padded to 257 MiB: `kling-4.0-image`'s 8K at 1:1, at the encoded bound. */
	png67: {
		width: 8192,
		height: 8192,
		mime: "image/png",
		make: async () =>
			padPng(
				await raw(8192, 8192, 4, 10)
					.png({ compressionLevel: 0, adaptiveFiltering: false })
					.toBuffer(),
				g13bBounds.bytes,
			),
	},
	/** One byte over the 8K profile's encoded bound. */
	overEncoded67: {
		width: 1000,
		height: 1000,
		mime: "image/png",
		make: async () => padPng(await paddedBase(), g13bBounds.bytes + 1),
	},
	/** One row over 8192². */
	over67: {
		width: 8192,
		height: 8193,
		mime: "image/png",
		make: () => lowEntropyPng(8192, 8193, 13),
	},
	/** Exactly the 8K profile's PNG classification bound, 1.25 × 8192². */
	verification84: {
		width: 10240,
		height: 8192,
		mime: "image/png",
		make: () => lowEntropyPng(10240, 8192, 14),
	},
	/** One row over the 8K profile's PNG classification bound. */
	over84: {
		width: 10240,
		height: 8193,
		mime: "image/png",
		make: () => lowEntropyPng(10240, 8193, 15),
	},
	/** A typical 8K PNG: RGB with four bits of noise a channel, deflate level 6. */
	typical67: {
		width: 8192,
		height: 8192,
		mime: "image/png",
		make: () => raw(8192, 8192, 3, 12, 15).png({ compressionLevel: 6 }).toBuffer(),
	},
	/** 8192² compressible 16-bit RGB PNG. */
	png16at67: { width: 8192, height: 8192, mime: "image/png", make: () => gradient16(8192, 8192) },
	/** 8192² 16-bit RGBA gradient, Adam7-interlaced, within the 8K profile's encoded bound. */
	adam7at67: {
		width: 8192,
		height: 8192,
		mime: "image/png",
		make: () => gradient16(8192, 8192, 4, true),
	},
	/** One row over 20 MP as JPEG, which keeps 20 MP on the 8K profile. */
	jpegOver20: {
		width: 5000,
		height: 4001,
		mime: "image/jpeg",
		make: () => lowEntropyJpeg(5000, 4001, 16),
	},
	/** Exactly 25 MP as JPEG. */
	jpegVerification25: {
		width: 5000,
		height: 5000,
		mime: "image/jpeg",
		make: () => lowEntropyJpeg(5000, 5000, 17),
	},
	/** One row over 25 MP as JPEG. */
	jpegOver25: {
		width: 5000,
		height: 5001,
		mime: "image/jpeg",
		make: () => lowEntropyJpeg(5000, 5001, 18),
	},
	/** One row over 20 MP as lossless WebP. */
	webpOver20: {
		width: 5000,
		height: 4001,
		mime: "image/webp",
		make: () => lowEntropyWebp(5000, 4001, 19),
	},
	/** D7's worst case: a high-entropy 4000×4000 JPEG within 16 MiB, rotated by EXIF. */
	cleanupJpeg: {
		width: 4000,
		height: 4000,
		mime: "image/jpeg",
		make: () =>
			raw(4000, 4000, 3, 9)
				.jpeg({ quality: 70, chromaSubsampling: "4:4:4" })
				.withMetadata({ orientation: 6 })
				.toBuffer(),
	},
} satisfies Record<string, Spec>;

export type GalleryFixtureName = keyof typeof specs;
export const galleryFixtureNames = Object.keys(specs) as GalleryFixtureName[];

export type GalleryFixture = {
	path: string;
	width: number;
	height: number;
	mime: Spec["mime"];
	size: number;
	sha256: string;
};

export type GalleryBounds<N extends GalleryFixtureName> = {
	directory: string;
	files: Record<N, GalleryFixture>;
	remove: () => Promise<void>;
};

/**
 * A new temporary directory for bound fixtures, so a caller can register its removal before it
 * generates. `remove` deletes the directory and stops a generation still running: one that
 * resumes afterwards rejects and removes anything it wrote, so a timed-out hook leaves nothing.
 */
export async function galleryBoundsDirectory() {
	const directory = await mkdtemp(join(tmpdir(), "siluet-gallery-bounds-"));
	let removed = false;
	const remove = async () => {
		removed = true;
		await rm(directory, { recursive: true, force: true });
	};
	const stopIfRemoved = () => {
		if (removed) throw new Error("The fixture directory was removed during generation.");
	};
	return {
		directory,
		remove,
		/** Generate the named fixtures into the directory, one at a time. */
		async generate<N extends GalleryFixtureName>(names: readonly N[]): Promise<GalleryBounds<N>> {
			const files = {} as Record<N, GalleryFixture>;
			try {
				for (const name of names) {
					stopIfRemoved();
					const { width, height, mime, make } = specs[name];
					const bytes = await make();
					stopIfRemoved();
					const path = join(directory, name);
					await writeFile(path, bytes, { mode: 0o600 });
					stopIfRemoved();
					const sha256 = createHash("sha256").update(bytes).digest("hex");
					files[name] = { path, width, height, mime, size: bytes.length, sha256 };
				}
			} catch (error) {
				await remove();
				throw error;
			}
			return { directory, files, remove };
		},
	};
}

/** Generate the named fixtures, one at a time, into a new temporary directory. */
export async function generateGalleryBounds<N extends GalleryFixtureName>(
	names: readonly N[],
): Promise<GalleryBounds<N>> {
	return (await galleryBoundsDirectory()).generate(names);
}
