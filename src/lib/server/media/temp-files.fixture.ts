import { readdirSync, readlinkSync } from "node:fs";
import sharp, { type Sharp } from "sharp";
import { cleanImage } from "../jobs/clean-image";
import { createThumbnail } from "./thumbnail";

// `temp-files.test.ts` runs this in a process of its own, since libvips reads its settings only at
// the start. It prints which images made sharp open a file in $TMPDIR, also one without a name.

const folder = process.env.TMPDIR ?? "";
const noise = crypto.getRandomValues(new Uint8Array(1600 * 1200 * 4));
const picture = () => sharp(noise, { raw: { width: 1600, height: 1200, channels: 4 } });
const kinds: Record<string, [type: string, image: Sharp]> = {
	jpeg: ["image/jpeg", picture().jpeg()],
	"progressive jpeg": ["image/jpeg", picture().jpeg({ progressive: true })],
	"turned jpeg": ["image/jpeg", picture().withMetadata({ orientation: 6 }).jpeg()],
	png: ["image/png", picture().png({ compressionLevel: 1 })],
	"interlaced png": ["image/png", picture().png({ compressionLevel: 1, progressive: true })],
	"turned 16-bit png": [
		"image/png",
		picture().toColourspace("rgb16").withMetadata({ orientation: 6 }).png({ compressionLevel: 1 }),
	],
	webp: ["image/webp", picture().webp({ effort: 0 })],
	gif: ["image/gif", picture().gif({ effort: 1 })],
};

const seen = new Set<string>();
async function watch(name: string, work: Promise<unknown>) {
	let isDone = false;
	const done = work.finally(() => {
		isDone = true;
	});
	while (!isDone) {
		for (const fd of readdirSync("/proc/self/fd"))
			try {
				if (readlinkSync(`/proc/self/fd/${fd}`).startsWith(folder)) seen.add(name);
			} catch {
				// Closed in the meantime.
			}
		await new Promise(setImmediate);
	}
	await done;
}
for (const [name, [type, image]] of Object.entries(kinds)) {
	const bytes = await image.toBuffer();
	await watch(
		name,
		cleanImage(async () => bytes, type),
	);
	await watch(
		name,
		createThumbnail(async () => bytes),
	);
}
console.log(JSON.stringify([...seen]));
