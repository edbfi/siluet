import { expect, test } from "bun:test";
import sharp from "sharp";
import { createThumbnail } from "./thumbnail";

const image = (width: number, height: number) =>
	sharp({ create: { width, height, channels: 3, background: "teal" } });

test.each([
	[1280, 960, 640, 480],
	[3000, 600, 640, 480],
	[300, 900, 300, 225],
	[10, 10, 10, 7],
])("%ix%i becomes %ix%i", async (width, height, w, h) => {
	const small = await createThumbnail(() => image(width, height).png().toBuffer());
	expect(await sharp(small).metadata()).toMatchObject({ format: "webp", width: w, height: h });
});

test("a photo's rotation is applied and its metadata dropped", async () => {
	const turned = await image(400, 800)
		.withMetadata({ orientation: 6 })
		.withExifMerge({ IFD0: { Artist: "Ada" } })
		.jpeg()
		.toBuffer();
	const { width, height, exif, orientation } = await sharp(
		await createThumbnail(async () => turned),
	).metadata();
	expect({ width, height, exif, orientation }).toEqual({
		width: 533,
		height: 400,
		exif: undefined,
		orientation: undefined,
	});
});

test("something that is not an image is refused", async () => {
	await expect(createThumbnail(async () => Buffer.from("<html>"))).rejects.toThrow();
});
