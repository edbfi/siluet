import sharp from "sharp";

const width = 640;
const height = 480;
const maxPixels = 200_000_000;

/** A small upright WebP for lists: the middle of the image, never enlarged. */
export async function createThumbnail(image: Buffer | string) {
	const input = sharp(image, { limitInputPixels: maxPixels });
	const { autoOrient } = await input.metadata();
	const scale = Math.min(1, autoOrient.width / width, autoOrient.height / height);
	return input
		.autoOrient()
		.resize(Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)), {
			fit: "cover",
		})
		.webp({ quality: 86, smartSubsample: true })
		.timeout({ seconds: 60 })
		.toBuffer();
}
