import sharp from "sharp";
import { largeProfile, thumbnailByteLimit } from "../../../shared/gallery/limits";

/** Only a checked Gallery cover can reach the thumbnail decoder. */
export async function encodeThumbnail(bytes: Buffer) {
	const input = sharp(bytes, { failOn: "warning", limitInputPixels: largeProfile.pngPixels });
	const {
		autoOrient: { width, height },
	} = await input.metadata();
	// Preserve the grid's center crop, including for portraits and very wide sources.
	const scale = Math.min(1, width / 640, height / 480);
	const output = await input
		.autoOrient()
		.resize(Math.max(1, Math.floor(640 * scale)), Math.max(1, Math.floor(480 * scale)), {
			fit: "cover",
			withoutEnlargement: true,
		})
		.webp({ quality: 86, smartSubsample: true })
		.timeout({ seconds: largeProfile.verifySeconds })
		.toBuffer();
	if (output.length > thumbnailByteLimit) throw new Error("Preview unavailable.");
	return output;
}
