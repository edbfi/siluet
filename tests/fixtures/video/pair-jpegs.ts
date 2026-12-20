import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { verifyPositionedImage } from "../../../src/lib/server/services/gallery/verify-image";
import {
	segment,
	withSegments,
} from "../../../src/lib/server/services/media-cleanup/original.fixture";
import { g13Bounds, noiseJpeg } from "../gallery-bounds";
import { wideClips } from "./wide-preview";

const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");

// A COM marker and length take four bytes. Leave room for the final header.
function padMaximum(jpeg: Buffer) {
	const comments: Buffer[] = [];
	let remaining = g13Bounds.bytes - jpeg.length;
	ok(remaining >= 4);
	while (remaining > 0) {
		const size = remaining <= 65_537 ? remaining : Math.min(65_537, remaining - 4);
		comments.push(segment(0xfe, Buffer.alloc(size - 4)));
		remaining -= size;
	}
	return withSegments(jpeg, ...comments);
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
	async function write(name: string, width: number, height: number, bytes: Buffer) {
		deepStrictEqual(await verifyPositionedImage(bytes, "image/jpeg", false), {
			mime: "image/jpeg",
			width,
			height,
		});
		const path = join(directory, `${name}.jpg`);
		await writeFile(path, bytes, { flag: "wx", mode: 0o400 });
		return { path, width, height, bytes: bytes.length, sha256: digest(bytes) };
	}
	async function matching(name: "landscape" | "portrait") {
		const clip = wideClips.find(
			({ width, height, seconds }) =>
				seconds === 46 && (name === "landscape" ? width > height : width < height),
		);
		ok(clip);
		const { width, height } = clip;
		return write(name, width, height, await noiseJpeg(width, height));
	}
	const landscape = await matching("landscape");
	const portrait = await matching("portrait");
	const source = await noiseJpeg(5000, 4000);
	const padded = padMaximum(source);
	strictEqual(padded.length, 80 * 1024 * 1024);
	// Compare full colour on this host. D5 itself reads the first channel only.
	strictEqual(await pixels(padded), await pixels(source));
	const maximum = await write("maximum", 5000, 4000, padded);
	const channelSha256 = await pixels(padded, true);
	return { versions, landscape, portrait, maximum: { ...maximum, channelSha256 } };
}
