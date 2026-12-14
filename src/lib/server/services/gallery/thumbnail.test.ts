import { expect, test } from "bun:test";
import sharp from "sharp";
import { encodePoster } from "./thumbnail";

test("poster accepts one actual still of the declared type and checks both input axes before decode", async () => {
	const image = (width: number, height: number) =>
		sharp({ create: { width, height, channels: 3, background: "#5463ba" } });
	const webp = await image(300, 400).webp().toBuffer();
	const jpeg = await image(300, 400).jpeg().toBuffer();
	for (const [type, bytes] of [
		["image/webp", webp],
		["image/jpeg", jpeg],
	] as const) {
		const output = await encodePoster(bytes, type);
		expect(await sharp(output).metadata()).toMatchObject({
			format: "webp",
			width: 300,
			height: 225,
		});
	}
	const animated = await sharp([webp, await sharp(webp).negate().webp().toBuffer()], {
		join: { animated: true },
	})
		.webp()
		.toBuffer();
	for (const [type, bytes] of [
		["image/jpeg", webp],
		["image/webp", jpeg],
		["image/png", await image(8, 8).png().toBuffer()],
		["image/webp", await image(641, 30).webp().toBuffer()],
		["image/jpeg", await image(20, 481).jpeg().toBuffer()],
		["image/jpeg", Buffer.concat([jpeg, jpeg])],
		["image/webp", animated],
		["image/webp", Buffer.alloc(512 * 1024 + 1)],
	] as const)
		await expect(encodePoster(bytes, type)).rejects.toThrow();
});
