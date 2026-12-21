import sharp from "sharp";
import { largeProfile, thumbnailByteLimit } from "../../../shared/gallery/limits";
import { walkWebp } from "../image-media/webp-container";
import { completeJpeg } from "./verify-image";

/** A private poster upload is a single frame, never an arbitrary decoder input. */
export async function encodePoster(bytes: Buffer, mime: string) {
	if (bytes.length > 512 * 1024) throw new Error("Frame too large.");
	if (mime === "image/webp") {
		const still = walkWebp(bytes);
		if (still.kind !== "still" || still.width > 640 || still.height > 480)
			throw new Error("Invalid WebP frame.");
	} else if (mime !== "image/jpeg" || !completeJpeg(bytes, false))
		throw new Error("Invalid JPEG frame.");
	return encode(bytes, true);
}

export async function encodeThumbnail(bytes: Buffer, profile = largeProfile) {
	return encode(bytes, false, profile);
}
async function encode(bytes: Buffer, poster: boolean, profile = largeProfile) {
	const input = sharp(bytes, {
		failOn: "warning",
		limitInputPixels: poster ? 640 * 480 : profile.pngPixels,
	});
	const metadata = await input.metadata();
	if (poster && (metadata.width > 640 || metadata.height > 480 || (metadata.pages ?? 1) !== 1))
		throw new Error("Invalid poster dimensions.");
	const {
		autoOrient: { width, height },
	} = metadata;
	// Preserve the grid's center crop, including for portraits and very wide sources.
	const scale = Math.min(1, width / 640, height / 480);
	const output = await input
		.autoOrient()
		.resize(Math.max(1, Math.floor(640 * scale)), Math.max(1, Math.floor(480 * scale)), {
			fit: "cover",
			withoutEnlargement: true,
		})
		.webp({ quality: 86, smartSubsample: true })
		.timeout({ seconds: profile.verifySeconds })
		.toBuffer();
	if (output.length > thumbnailByteLimit) throw new Error("Preview unavailable.");
	return output;
}
