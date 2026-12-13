import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { exifOrientation } from "../../../../../tests/fixtures/local-image";
import { cleanJpeg } from "./jpeg";
import { jpegMaxBytes, readJpeg } from "./jpeg-markers";
import {
	insert,
	orientations,
	photo,
	sampling,
	scene,
	score,
	withinBounds,
} from "./jpeg-orientation.fixture";

describe("orientation re-encode", () => {
	test.each([
		[4000, 3000, "4:2:0"],
		[3001, 2001, "4:4:4"],
	] as const)(
		"orientations 2–8 of %d×%d %s photos stay within bounds",
		async (width, height, subsampling) => {
			const jpeg = await photo(width, height, { noise: 20, subsampling });
			const [luma, ...chroma] = sampling(jpeg);
			for (const orientation of orientations) {
				const { bytes } = await cleanJpeg(insert(jpeg, exifOrientation(orientation)));
				const swap = orientation >= 5;
				expect(readJpeg(bytes).frame).toMatchObject({
					width: swap ? height : width,
					height: swap ? width : height,
				});
				const [outLuma, ...outChroma] = sampling(bytes);
				expect([outLuma.h, outLuma.v]).toEqual([luma.h, luma.v]);
				expect(outChroma.map(({ h, v }) => [h, v])).toEqual(chroma.map(() => [1, 1]));
				withinBounds(await score(jpeg, bytes, orientation, 3));
			}
		},
		180_000,
	);

	// The walker reads every progressive scan; the whole cleanup fits the 30 s preparation deadline.
	test("keeps a 16 MP progressive photo byte-identical within the preparation deadline", async () => {
		const [width, height] = [4000, 4000];
		const jpeg = await sharp(scene(width, height, 20), { raw: { width, height, channels: 3 } })
			.jpeg({ quality: 90, progressive: true })
			.toBuffer();
		expect(jpeg.length).toBeLessThanOrEqual(jpegMaxBytes);
		expect(await cleanJpeg(jpeg)).toEqual({ bytes: jpeg, transform: "none" });
	}, 30_000);

	test("high-entropy 16 MP rotated: size reported, ≤ 30,000,000", async () => {
		const jpeg = await photo(4000, 4000, { noise: 255, quality: 70, subsampling: "4:4:4" });
		expect(jpeg.length).toBeLessThan(jpegMaxBytes);
		const { bytes } = await cleanJpeg(insert(jpeg, exifOrientation(6)));
		// Larger than the 16 MiB source limit, within ToAPIs' 30,000,000 bytes.
		expect(bytes.length).toBeGreaterThan(jpegMaxBytes);
		expect(bytes.length).toBeLessThanOrEqual(30_000_000);
	}, 60_000);
});
