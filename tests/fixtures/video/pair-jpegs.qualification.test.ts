import { expect, test } from "bun:test";
import { galleryBoundsDirectory } from "../gallery-bounds";
import { startProviderFixtures } from "../provider-connections";
import { pairCaptureJpeg, pairJpegPins, writePairJpegs } from "./pair-jpegs";
import { fileIdentity } from "./text-frame-mp4";

test("the HappyWan last frames on disk match the pinned D8 inputs", async () => {
	const scratch = await galleryBoundsDirectory();
	try {
		const files = await writePairJpegs(scratch.directory);
		for (const name of ["landscape", "portrait", "maximum"] as const) {
			expect(files[name]).toMatchObject(pairJpegPins[name]);
			expect(pairJpegPins[name]).toMatchObject(await fileIdentity(files[name].path));
		}
	} finally {
		await scratch.remove();
	}
}, 60_000);

test("the unknown-length HappyWan JPEG streams exactly 512 MiB", async () => {
	const local = startProviderFixtures(pairCaptureJpeg);
	try {
		const response = await fetch(local.env.SILUET_TEST_PROVIDER_ORIGIN);
		expect(response.headers.get("content-type")).toBe("image/jpeg");
		expect(response.headers.has("content-length")).toBe(false);
		const hash = new Bun.CryptoHasher("sha256");
		let bytes = 0;
		if (!response.body) throw new Error("Missing capture body.");
		for await (const chunk of response.body) {
			hash.update(chunk);
			bytes += chunk.length;
		}
		expect(bytes).toBe(512 * 1024 * 1024);
		expect(pairJpegPins.capture).toMatchObject({ bytes, sha256: hash.digest("hex") });
	} finally {
		await local.stop();
	}
}, 60_000);
