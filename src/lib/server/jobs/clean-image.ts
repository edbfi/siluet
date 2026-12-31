import sharp, { type Sharp } from "sharp";
import { imageTurn } from "../media/image-turn";

/**
 * An image keeps its format, since a mask needs exact pixels and its transparency. The most
 * megapixels keep the memory for one image at about 1 GB, for a computer with 2 GB: a pixel takes up
 * to 15 bytes in a JPEG, PNG or GIF, and 50 in a WebP with transparency.
 */
const formats: Record<string, { encode: (image: Sharp) => Sharp; megapixels: number }> = {
	"image/jpeg": {
		encode: (image) => image.jpeg({ quality: 95, chromaSubsampling: "4:4:4" }),
		megapixels: 52,
	},
	"image/png": { encode: (image) => image.png(), megapixels: 52 },
	"image/webp": {
		encode: (image) => image.webp({ quality: 95, alphaQuality: 100, smartSubsample: true }),
		megapixels: 20,
	},
	"image/gif": { encode: (image) => image.gif(), megapixels: 50 },
};
/** Sharp would turn these into 8-bit colour. */
const keptSpaces = ["b-w", "grey16", "rgb16"];

/** The image has more pixels than this computer may have memory for. */
export class TooManyPixels extends Error {
	constructor(
		readonly megapixels: number,
		readonly isAnimation: boolean,
	) {
		super(`Siluet cleans images of up to ${megapixels} megapixels.`);
	}
}

/**
 * A copy without EXIF, GPS, XMP, IPTC or text notes. It is upright and keeps its colour profile.
 * Throws when the image cannot be read, or when anything private would remain.
 */
export const cleanImage = (read: () => Promise<Buffer>, type: string) =>
	imageTurn(async () => {
		const format = Object.hasOwn(formats, type) ? formats[type] : undefined;
		if (!format) throw new Error("This kind of image cannot be cleaned.");
		const animated = type === "image/gif" || type === "image/webp";
		// Checked below, for an answer that says what to do. Until then only its header is read.
		const input = sharp(await read(), { limitInputPixels: false, animated });
		const { space, autoOrient, pages = 1, ...size } = await input.metadata();
		// The height of an animation is that of all its pictures.
		if (size.width * size.height > format.megapixels * 1e6)
			throw new TooManyPixels(format.megapixels, pages > 1);
		let image = input.autoOrient().timeout({ seconds: 60 });
		// A CMYK image becomes RGB, which its own profile does not describe.
		if (space !== "cmyk") image = image.keepIccProfile();
		if (space && keptSpaces.includes(space)) image = image.toColourspace(space);
		const cleaned = await format.encode(image).toBuffer();
		const { exif, xmp, iptc, comments, orientation, width, height } = await sharp(cleaned, {
			animated,
		}).metadata();
		if (exif || xmp || iptc || comments?.length || (orientation ?? 1) !== 1)
			throw new Error("The image still has metadata.");
		if (width !== autoOrient.width || height !== autoOrient.height)
			throw new Error("The image changed its size.");
		return cleaned;
	});
