import { chmod } from "node:fs/promises";
import sharp, { type Sharp } from "sharp";

const maxPixels = 200_000_000;

/** An image keeps its format, since a mask needs exact pixels and its transparency. */
const encoders: Record<string, (image: Sharp) => Sharp> = {
	"image/jpeg": (image) => image.jpeg({ quality: 95, chromaSubsampling: "4:4:4" }),
	"image/png": (image) => image.png(),
	"image/webp": (image) => image.webp({ quality: 95, alphaQuality: 100, smartSubsample: true }),
	"image/gif": (image) => image.gif(),
};
/** Sharp would turn these into 8-bit colour. */
const keptSpaces = ["b-w", "grey16", "rgb16"];

/**
 * Write a copy without EXIF, GPS, XMP, IPTC or text notes. It is upright and keeps its colour profile.
 * Throws when the image cannot be read, or when anything private would remain.
 */
export async function cleanImage(source: string, type: string, target: string) {
	const encode = Object.hasOwn(encoders, type) ? encoders[type] : undefined;
	if (!encode) throw new Error("This kind of image cannot be cleaned.");
	const animated = type === "image/gif" || type === "image/webp";
	const input = sharp(source, { limitInputPixels: maxPixels, animated });
	const { space, autoOrient } = await input.metadata();
	let image = input.autoOrient().timeout({ seconds: 60 });
	// A CMYK image becomes RGB, which its own profile does not describe.
	if (space !== "cmyk") image = image.keepIccProfile();
	if (space && keptSpaces.includes(space)) image = image.toColourspace(space);
	await encode(image).toFile(target);
	await chmod(target, 0o600);
	const { exif, xmp, iptc, comments, orientation, width, height } = await sharp(target, {
		animated,
	}).metadata();
	if (exif || xmp || iptc || comments?.length || (orientation ?? 1) !== 1)
		throw new Error("The image still has metadata.");
	if (width !== autoOrient.width || height !== autoOrient.height)
		throw new Error("The image changed its size.");
}
