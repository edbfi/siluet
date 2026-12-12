import { expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import sharp from "sharp";
import { privateLayerText } from "../../providers/poyo/layer-text";
import { chunk, png } from "../media-cleanup/original.fixture";
import { verifyImage, verifyPositionedImage } from "./verify-image";

const raw = Buffer.from([255, 0, 0, 96, 0, 0, 255, 255]);
const pixels = () => sharp(raw, { raw: { width: 2, height: 1, channels: 4 } });

test("layer verification requires transparency, bound type and upright bytes", async () => {
	const png = await pixels().png().toBuffer();
	const palette = await pixels().png({ palette: true }).toBuffer();
	const opaque = await pixels().removeAlpha().png().toBuffer();
	const jpeg = await pixels().jpeg().toBuffer();
	const rotated = await pixels().jpeg().withMetadata({ orientation: 6 }).toBuffer();
	const upright = await pixels().jpeg().withMetadata({ orientation: 1 }).toBuffer();
	for (const image of [png, palette]) {
		expect(await verifyPositionedImage(image, "image/png", true)).toEqual({
			mime: "image/png",
			width: 2,
			height: 1,
		});
	}
	await expect(verifyPositionedImage(opaque, "image/png", true)).rejects.toThrow();
	await expect(verifyPositionedImage(jpeg, "image/png", false)).rejects.toThrow();
	await expect(verifyPositionedImage(rotated, "image/jpeg", false)).rejects.toMatchObject({
		reason: "unsupported-image",
	});
	await expect(
		verifyPositionedImage(rotated.subarray(0, -2), "image/jpeg", false),
	).rejects.not.toMatchObject({ reason: "unsupported-image" });
	expect(await verifyPositionedImage(upright, "image/jpeg", false)).toMatchObject({
		mime: "image/jpeg",
	});
});

test("only a complete animated PNG stops positioned Save retries", async () => {
	const control = Buffer.alloc(8);
	control.writeUInt32BE(2); // Two 2×2 frames, the default image followed by black.
	const frame = Buffer.alloc(26);
	frame.writeUInt32BE(2, 4);
	frame.writeUInt32BE(2, 8);
	const first = png(chunk("acTL", control), chunk("fcTL", frame));
	frame.writeUInt32BE(1);
	const image = Buffer.concat([
		first.subarray(0, -12),
		chunk("fcTL", frame),
		chunk("fdAT", Buffer.concat([Buffer.from([0, 0, 0, 2]), deflateSync(Buffer.alloc(14))])),
		first.subarray(-12),
	]);
	await expect(verifyPositionedImage(image, "image/png", false)).rejects.toMatchObject({
		reason: "unsupported-image",
	});
	await expect(
		verifyPositionedImage(image.subarray(0, -2), "image/png", false),
	).rejects.not.toMatchObject({ reason: "unsupported-image" });
	await expect(verifyImage(image)).rejects.not.toMatchObject({ reason: "unsupported-image" });
});

test.each([
	["jpeg", 6_000, 4_500],
	["png", 16_385, 1],
] as const)(
	"a complete positioned %s outside the size profile is unsupported",
	async (format, width, height) => {
		const mime = `image/${format}` as const;
		const image = await sharp({ create: { width, height, channels: 3, background: "#123456" } })
			.toFormat(format)
			.toBuffer();
		await expect(verifyPositionedImage(image, mime, false)).rejects.toMatchObject({
			reason: "unsupported-image",
		});
		await expect(
			verifyPositionedImage(image.subarray(0, -2), mime, false),
		).rejects.not.toMatchObject({
			reason: "unsupported-image",
		});
	},
);

test("optional text omits unsafe values and out-of-canvas OCR while preserving good data", () => {
	const entry = {
		name: "fixture-secret",
		description: "private https://private.example.com/media?signed=1",
		ocr: {
			text: "An authored fixture\nSecond line",
			lines: [
				{
					bounding_box: { absolute: [1, 2, 22, 38] },
					runs: [
						{
							text: "An authored fixture",
							style: { foreground_color: "#FFAABB93", similar_font_family: "Example", bold: true },
						},
						{
							text: "Visible",
							style: { foreground_color: "url(https://private.example.com/color)", italic: true },
						},
					],
				},
				{ bounding_box: { absolute: [0, 0, 2, 80] }, runs: [{ text: "Second line" }] },
			],
		},
	};
	expect(privateLayerText(entry, 40, 40, "fixture-secret")).toEqual({
		omitted: true,
		ocr: {
			text: "An authored fixture\nSecond line",
			lines: [
				{
					box: [1, 2, 22, 38],
					runs: [
						{
							text: "An authored fixture",
							style: { foreground_color: "#FFAABB93", similar_font_family: "Example", bold: true },
						},
						{ text: "Visible", style: { italic: true } },
					],
				},
			],
		},
	});
});
