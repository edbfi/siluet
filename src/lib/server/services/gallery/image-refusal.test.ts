import { expect, test } from "bun:test";
import sharp from "sharp";
import { chunk, png } from "../media-cleanup/original.fixture";
import { imageRefusal } from "./image-refusal";
import { verifyImage } from "./verify-image";

async function refusal(bytes: Buffer) {
	const error = await verifyImage(bytes).catch((cause: unknown) => cause);
	// Legacy Save still treats an image outside its verification budget as a retrieval failure.
	expect(error).toBeInstanceOf(Error);
	expect(error).not.toHaveProperty("reason");
	return imageRefusal(error, bytes);
}

test("a complete animated PNG is outside the still profile only after checking every chunk", async () => {
	const control = Buffer.alloc(8);
	control.writeUInt32BE(1);
	const frame = Buffer.alloc(26);
	frame.writeUInt32BE(2, 4);
	frame.writeUInt32BE(2, 8);
	const image = png(chunk("acTL", control), chunk("fcTL", frame));
	const corrupt = Buffer.from(image);
	corrupt[corrupt.length - 13] ^= 1; // IDAT checksum after the animation controls.
	for (const bytes of [image.subarray(0, -1), corrupt])
		expect(await refusal(bytes)).toEqual({ classification: "damaged", reason: "decode" });
	expect(await refusal(image)).toEqual({ classification: "unsupported", reason: "profile" });
});

test.each([
	[32_769, 1],
	[1, 32_769],
])("a complete %i × %i image exceeds the verification edge", async (width, height) => {
	const image = await sharp({ create: { width, height, channels: 3, background: "#123456" } })
		.png()
		.toBuffer();
	expect(await refusal(image.subarray(0, -1))).toEqual({
		classification: "damaged",
		reason: "decode",
	});
	expect(await refusal(image)).toEqual({ classification: "unsupported", reason: "dimensions" });
});

test("a decodable image over the saved edge reports unsupported dimensions", async () => {
	const image = await sharp({
		create: { width: 16_385, height: 1, channels: 3, background: "#123456" },
	})
		.png()
		.toBuffer();
	const error = await verifyImage(image).catch((cause: unknown) => cause);
	expect(error).toMatchObject({ reason: "unsupported-image" });
	expect(imageRefusal(error, image)).toEqual({
		classification: "unsupported",
		reason: "dimensions",
	});
});
