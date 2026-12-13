import { expect } from "bun:test";
import sharp from "sharp";
import { readJpeg } from "./jpeg-markers";
import { compareSamples, orientationBounds } from "./jpeg-orient";

export function insert(jpeg: Buffer, ...markers: Buffer[]) {
	return Buffer.concat([jpeg.subarray(0, 2), ...markers, jpeg.subarray(2)]);
}

const coordinates = (o: number, x: number, y: number, w: number, h: number) =>
	[
		[x, y],
		[w - 1 - x, y],
		[w - 1 - x, h - 1 - y],
		[x, h - 1 - y],
		[y, x],
		[y, h - 1 - x],
		[w - 1 - y, h - 1 - x],
		[w - 1 - y, x],
	][o - 1];

export function scene(width: number, height: number, noise = 0) {
	// An asymmetric picture: a bright block near the top-left corner, opposing
	// gradients and a diagonal texture expose any wrong turn or mirror.
	const data = Buffer.alloc(width * height * 3);
	let seed = 7;
	const random = () => {
		seed = (seed * 1103515245 + 12345) >>> 0;
		return seed / 2 ** 32 - 0.5;
	};
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const offset = (y * width + x) * 3;
			const block = x < width / 3 && y < height / 4;
			const values = [block ? 230 : (x * 255) / width, (y * 255) / height, ((x + 2 * y) % 97) * 2];
			for (let c = 0; c < 3; c++) {
				data[offset + c] = Math.max(0, Math.min(255, Math.round(values[c] + random() * noise)));
			}
		}
	}
	return data;
}

export async function photo(
	width: number,
	height: number,
	{ noise = 0, quality = 90, subsampling = "4:2:0" } = {},
) {
	return sharp(scene(width, height, noise), { raw: { width, height, channels: 3 } })
		.jpeg({ quality, chromaSubsampling: subsampling })
		.toBuffer();
}

// Score every step-th output pixel against the source pixel it should show.
export async function score(source: Buffer, cleaned: Buffer, orientation: number, step = 1) {
	const a = await sharp(source, { ignoreIcc: true }).raw().toBuffer({ resolveWithObject: true });
	const b = await sharp(cleaned, { ignoreIcc: true }).raw().toBuffer({ resolveWithObject: true });
	expect(b.info.channels).toBe(a.info.channels);
	const channels = a.info.channels;
	const expected: number[] = [];
	const actual: number[] = [];
	for (let y = 0; y < b.info.height; y += step) {
		for (let x = 0; x < b.info.width; x += step) {
			const [sx, sy] = coordinates(orientation, x, y, a.info.width, a.info.height);
			for (let c = 0; c < channels; c++) {
				expected.push(a.data[(sy * a.info.width + sx) * channels + c]);
				actual.push(b.data[(y * b.info.width + x) * channels + c]);
			}
		}
	}
	return compareSamples(Uint8Array.from(expected), Uint8Array.from(actual), channels);
}

export function withinBounds(result: Awaited<ReturnType<typeof score>>) {
	expect(result.lumaPsnr).toBeGreaterThanOrEqual(orientationBounds.lumaPsnr);
	expect(result.lumaP999).toBeLessThanOrEqual(orientationBounds.lumaP999);
	expect(result.rgbPsnr).toBeGreaterThanOrEqual(orientationBounds.rgbPsnr);
}

export const sampling = (bytes: Buffer) =>
	readJpeg(bytes, { maxBytes: 30_000_000 }).frame.components;
export const orientations = [2, 3, 4, 5, 6, 7, 8];
