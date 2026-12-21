import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { verifyPositionedImage } from "../../../src/lib/server/services/gallery/verify-image";
import {
	restartJpeg,
	segment,
	withSegments,
} from "../../../src/lib/server/services/media-cleanup/original.fixture";
import { g13Bounds, noiseJpeg } from "../gallery-bounds";
import { wideClips } from "./wide-preview";

const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const MiB = 1024 * 1024;

export const pairJpegPins = {
	landscape: {
		width: 2206,
		height: 946,
		bytes: 6_136_745,
		sha256: "dc3a4be84aa31cde1ea1aac15c2553463ce9f036fd8435952d0c837d5da382bc",
	},
	portrait: {
		width: 946,
		height: 2206,
		bytes: 6_136_613,
		sha256: "62f5f27e7a20a1cb6520b39ce27ab75c10b1392ceca76c0c932e64993da16245",
	},
	maximum: {
		width: 5000,
		height: 4000,
		bytes: 80 * MiB,
		sha256: "133bcdd16a418e8064b399c8d2da23ca62b6dbf08ed443b470bad9b13708633c",
		channelSha256: "a40d8d65b60a4df7dc19c18d37ab9ba82b8fbd5c3f4c6b2866d289eff47aa90a",
	},
	capture: {
		width: 8,
		height: 8,
		bytes: 512 * MiB,
		sha256: "4f78faf96deb25ca094a89f8fb5a76b1b778755f860669284fd8dc732e9ae34f",
	},
} as const;

// A COM marker and length take four bytes. Leave room for the final header.
function padJpeg(jpeg: Buffer, bytes: number) {
	const comments: Buffer[] = [];
	let remaining = bytes - jpeg.length;
	ok(remaining >= 4);
	while (remaining > 0) {
		const size = remaining <= 65_537 ? remaining : Math.min(65_537, remaining - 4);
		comments.push(segment(0xfe, Buffer.alloc(size - 4)));
		remaining -= size;
	}
	return withSegments(jpeg, ...comments);
}

/** Capture only, beyond D5. Reuse a MiB of complete COM segments after SOI. */
export function pairCaptureJpegParts() {
	const jpeg = padJpeg(restartJpeg(1, 1), MiB);
	const comment = segment(0xfe, Buffer.alloc(65_536 - 4));
	const block = Buffer.concat(Array<Buffer>(16).fill(comment));
	return [jpeg.subarray(0, 2), ...Array<Buffer>(511).fill(block), jpeg.subarray(2)];
}

export function pairCaptureJpeg() {
	const parts = pairCaptureJpegParts();
	let index = 0;
	const body = new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (index === parts.length) return controller.close();
			// Flush headers without a length before pacing the remaining body.
			if (index) await Bun.sleep(3);
			controller.enqueue(parts[index++]);
		},
	});
	return new Response(body, { headers: { "content-type": "image/jpeg" } });
}

async function pixels(jpeg: Buffer, firstChannel = false) {
	const warnings: string[] = [];
	const decoder = sharp(jpeg, { failOn: "warning" }).on("warning", (warning) =>
		warnings.push(warning),
	);
	if (firstChannel) decoder.extractChannel(0);
	const { data, info } = await decoder
		.raw({ depth: "uchar" })
		.toBuffer({ resolveWithObject: true });
	deepStrictEqual(warnings, []);
	strictEqual(info.width, 5000);
	strictEqual(info.height, 4000);
	strictEqual(data.length, firstChannel ? 20_000_000 : 60_000_000);
	return digest(data);
}

/** Generate once before starting any measured process. The caller owns the scratch directory. */
export async function writePairJpegs(directory: string) {
	const { sharp: version, vips, mozjpeg } = sharp.versions;
	const versions = { sharp: version, vips, mozjpeg };
	deepStrictEqual(versions, { sharp: "0.35.6", vips: "8.18.8", mozjpeg: "0826579" });
	async function write(name: "landscape" | "portrait" | "maximum", bytes: Buffer) {
		const pin = pairJpegPins[name];
		const { width, height } = pin;
		const sha256 = digest(bytes);
		strictEqual(bytes.length, pin.bytes);
		strictEqual(sha256, pin.sha256);
		deepStrictEqual(await verifyPositionedImage(bytes, "image/jpeg", false), {
			mime: "image/jpeg",
			width,
			height,
		});
		const path = join(directory, `${name}.jpg`);
		await writeFile(path, bytes, { flag: "wx", mode: 0o400 });
		return { path, width, height, bytes: bytes.length, sha256 };
	}
	async function matching(name: "landscape" | "portrait") {
		const clip = wideClips.find(
			({ width, height, seconds }) =>
				seconds === 46 && (name === "landscape" ? width > height : width < height),
		);
		ok(clip);
		const { width, height } = clip;
		return write(name, await noiseJpeg(width, height));
	}
	const landscape = await matching("landscape");
	const portrait = await matching("portrait");
	const source = await noiseJpeg(5000, 4000);
	const padded = padJpeg(source, g13Bounds.bytes);
	// Compare full colour on this host. D5 itself reads the first channel only.
	strictEqual(await pixels(padded), await pixels(source));
	const maximum = await write("maximum", padded);
	const channelSha256 = await pixels(padded, true);
	strictEqual(channelSha256, pairJpegPins.maximum.channelSha256);
	return { versions, landscape, portrait, maximum: { ...maximum, channelSha256 } };
}
