import sharp from "sharp";
import { imageTurn } from "./image-turn";

const width = 640;
const height = 480;
/** With 16-bit colour and transparency, this many take 900 MB of memory. */
const maxPixels = 100_000_000;

/** A small upright WebP for lists: the middle of the image, never enlarged. */
export const createThumbnail = (read: () => Promise<Buffer>) =>
	imageTurn(async () => {
		const input = sharp(await read(), { limitInputPixels: maxPixels });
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
	});
