import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import sharp from "sharp";
import {
	type GalleryBounds,
	type GalleryFixtureName,
	g13Bounds,
	g13bBounds,
	galleryBoundsDirectory,
	galleryFixtureNames,
	generateGalleryBounds,
	noise,
} from "../../../../../tests/fixtures/gallery-bounds";
import { largeProfile } from "../../../shared/gallery/limits";
import { verifyImage } from "./verify-image";

// Generate each boundary image once for the fixture checks and the production verifier.

const formats = { "image/png": "png", "image/jpeg": "jpeg", "image/webp": "webp" } as const;
// G13b's suites generate one large fixture at a time.
const g13bNames = [
	"png67",
	"overEncoded67",
	"over67",
	"verification84",
	"over84",
	"typical67",
	"png16at67",
	"adam7at67",
	"jpegOver20",
	"jpegVerification25",
	"jpegOver25",
	"webpOver20",
] as const satisfies readonly GalleryFixtureName[];
type G13bName = (typeof g13bNames)[number];
const g13Names = galleryFixtureNames.filter(
	(name): name is Exclude<GalleryFixtureName, G13bName> =>
		!(g13bNames as readonly string[]).includes(name),
);
test("the same seed yields the same noise, and another seed does not", () => {
	const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
	expect(digest(noise(1 << 20, 1))).toBe(digest(noise(1 << 20, 1)));
	expect(digest(noise(1 << 20, 1))).not.toBe(digest(noise(1 << 20, 2)));
	expect(Math.max(...noise(4096, 3, 3))).toBe(3);
});

test("a directory removed while its fixtures generate stops them and leaves nothing", async () => {
	const fixtures = await galleryBoundsDirectory();
	const name = fixtures.directory.split("/").at(-1);
	const generating = fixtures.generate(["current", "encodedBound"]);
	await fixtures.remove();
	await expect(generating).rejects.toThrow("removed");
	expect(await readdir(tmpdir())).not.toContain(name);
}, 60_000);

test("removing the fixtures deletes their directory", async () => {
	const set = await generateGalleryBounds(["current"]);
	await set.remove();
	await expect(stat(set.directory)).rejects.toMatchObject({ code: "ENOENT" });
}, 60_000);

describe("standard profile", () => {
	let bounds: GalleryBounds<Exclude<GalleryFixtureName, G13bName>>;

	beforeAll(async () => {
		bounds = await generateGalleryBounds(g13Names);
	}, 60_000);

	afterAll(() => bounds?.remove(), 60_000);

	test.each([
		["png20", "image/png"],
		["jpeg20", "image/jpeg"],
		["webp20", "image/webp"],
		["png16", "image/png"],
	] as const)(
		"a 5000×4000 %s saves",
		async (name, mime) => {
			const bytes = await readFile(bounds.files[name].path);
			expect(await verifyImage(bytes)).toEqual({ mime, width: 5000, height: 4000 });
		},
		60_000,
	);

	test.each(["over20", "verification25"] as const)(
		"a complete %s image is held as unsupported",
		async (name) => {
			const bytes = await readFile(bounds.files[name].path);
			await expect(verifyImage(bytes)).rejects.toMatchObject({ reason: "unsupported-image" });
		},
		60_000,
	);

	test("a complete image one row past 25 MP keeps the retrieval outcome", async () => {
		const bytes = await readFile(bounds.files.over25.path);
		const error = await verifyImage(bytes).catch((reason: unknown) => reason);
		expect(error).toBeInstanceOf(Error);
		expect(error).not.toHaveProperty("reason");
	}, 60_000);

	test("a regenerated fixture has the same SHA-256 and length", async () => {
		const again = await generateGalleryBounds(["current", "encodedBound"]);
		try {
			for (const name of ["current", "encodedBound"] as const) {
				expect(again.files[name].sha256).toBe(bounds.files[name].sha256);
				expect(again.files[name].size).toBe(bounds.files[name].size);
			}
		} finally {
			await again.remove();
		}
	}, 60_000);

	test("every fixture lands in the temporary directory, and its record matches the file", async () => {
		expect(bounds.directory).toContain("siluet-gallery-bounds-");
		for (const name of g13Names) {
			const file = bounds.files[name];
			expect(dirname(file.path)).toBe(bounds.directory);
			const bytes = await readFile(file.path);
			expect(bytes.length).toBe(file.size);
			expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
			const { width, height, format } = await sharp(bytes).metadata();
			expect({ name, width, height, format }).toEqual({
				name,
				width: file.width,
				height: file.height,
				format: formats[file.mime],
			});
		}
	}, 60_000);

	test("the 20 MP fixtures sit at the pixel bound and within the encoded bound", async () => {
		for (const name of ["png20", "jpeg20", "webp20", "png16"] as const) {
			const file = bounds.files[name];
			expect(file.width * file.height).toBe(g13Bounds.pixels);
			expect(file.size).toBeLessThanOrEqual(g13Bounds.bytes);
		}
		// The stored RGBA PNG is the basis for the encoded bound.
		expect(bounds.files.png20.size).toBeGreaterThan(80_000_000);
		const png16 = await sharp(bounds.files.png16.path).metadata();
		expect(png16.depth).toBe("ushort");
		expect(bounds.files.flux4k.width * bounds.files.flux4k.height).toBe(16_777_216);
	}, 60_000);

	test("the padded PNGs are exactly the encoded bound and one byte over it", () => {
		expect(bounds.files.encodedBound.size).toBe(83_886_080);
		expect(bounds.files.overEncoded.size).toBe(83_886_081);
	});

	test("the hold fixtures straddle 20 MP and 25 MP and stay within the encoded bound", () => {
		const { over20, verification25, over25 } = bounds.files;
		expect(over20.width * over20.height).toBe(g13Bounds.pixels + 5000);
		expect(verification25.width * verification25.height).toBe(g13Bounds.verificationPixels);
		expect(over25.width * over25.height).toBe(g13Bounds.verificationPixels + 5000);
		for (const file of [over20, verification25, over25])
			expect(file.size).toBeLessThanOrEqual(g13Bounds.bytes);
	});

	test("the current-bound and D7 fixtures stay within today's 32 MiB and cleanup's 16 MiB", async () => {
		expect(bounds.files.current.width * bounds.files.current.height).toBe(16_000_000);
		expect(bounds.files.current.size).toBeLessThanOrEqual(32 * 1024 * 1024);
		expect(bounds.files.cleanupJpeg.size).toBeLessThanOrEqual(16 * 1024 * 1024);
		expect((await sharp(bounds.files.cleanupJpeg.path).metadata()).orientation).toBe(6);
	}, 60_000);
});

/** What each 8K-profile fixture must be: its size against G13b's bounds and its interlace byte. */
const g13bExpected: Record<
	G13bName,
	{
		pixels: number;
		size: (size: number) => boolean;
		outcome: "saved" | "unsupported" | "retrieval" | "download limit";
	}
> = {
	png67: {
		outcome: "saved",
		pixels: g13bBounds.pngPixels,
		size: (size) => size === g13bBounds.bytes,
	},
	overEncoded67: {
		outcome: "download limit",
		pixels: 1_000_000,
		size: (size) => size === g13bBounds.bytes + 1,
	},
	over67: {
		outcome: "unsupported",
		pixels: g13bBounds.pngPixels + 8192,
		size: (size) => size <= g13bBounds.bytes,
	},
	verification84: {
		outcome: "unsupported",
		pixels: g13bBounds.pngVerificationPixels,
		size: (size) => size <= g13bBounds.bytes,
	},
	over84: {
		outcome: "retrieval",
		pixels: g13bBounds.pngVerificationPixels + 10240,
		size: (size) => size <= g13bBounds.bytes,
	},
	// About Poyo.ai's "about 100 MB" typical 8K PNG.
	typical67: {
		outcome: "saved",
		pixels: g13bBounds.pngPixels,
		size: (size) => size > 100_000_000 && size < 120_000_000,
	},
	png16at67: {
		outcome: "saved",
		pixels: g13bBounds.pngPixels,
		size: (size) => size <= g13bBounds.bytes,
	},
	adam7at67: {
		outcome: "saved",
		pixels: g13bBounds.pngPixels,
		size: (size) => size <= g13bBounds.bytes,
	},
	jpegOver20: {
		outcome: "unsupported",
		pixels: g13Bounds.pixels + 5000,
		size: (size) => size <= g13Bounds.bytes,
	},
	jpegVerification25: {
		outcome: "unsupported",
		pixels: g13Bounds.verificationPixels,
		size: (size) => size <= g13Bounds.bytes,
	},
	jpegOver25: {
		outcome: "retrieval",
		pixels: g13Bounds.verificationPixels + 5000,
		size: (size) => size <= g13Bounds.bytes,
	},
	webpOver20: {
		outcome: "unsupported",
		pixels: g13Bounds.pixels + 5000,
		size: (size) => size <= g13Bounds.bytes,
	},
};

test("G13b's bounds are 8192², 1.25 × 8192² and 257 MiB", () => {
	const { pngPixels, pngVerificationPixels, bytes }: Record<keyof typeof g13bBounds, number> =
		g13bBounds;
	expect({ pngPixels, pngVerificationPixels, bytes }).toEqual({
		pngPixels: 8192 * 8192,
		pngVerificationPixels: 10240 * 8192,
		bytes: 269_484_032,
	});
	expect(pngVerificationPixels).toBe(pngPixels * 1.25);
});

// Keep one 8K fixture on disk at a time. Both its encoding checks and Gallery's
// production verifier use that file before the suite removes it.
for (const name of g13bNames) {
	describe(name, () => {
		let set: GalleryBounds<typeof name>;
		let directory: Awaited<ReturnType<typeof galleryBoundsDirectory>>;
		beforeAll(async () => {
			directory = await galleryBoundsDirectory();
			set = await directory.generate([name]);
		}, 120_000);
		afterAll(async () => {
			if (!directory) return;
			await directory.remove();
			await expect(stat(directory.directory)).rejects.toMatchObject({ code: "ENOENT" });
		}, 60_000);

		test("the fixture has its size, format and interlace byte", async () => {
			const file = set.files[name];
			expect(dirname(file.path)).toBe(set.directory);
			const bytes = await readFile(file.path);
			expect(bytes.length).toBe(file.size);
			expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
			expect(file.width * file.height).toBe(g13bExpected[name].pixels);
			expect(g13bExpected[name].size(file.size)).toBe(true);
			const metadata = await sharp(bytes).metadata();
			expect([metadata.width, metadata.height, metadata.format]).toEqual([
				file.width,
				file.height,
				formats[file.mime],
			]);
			if (file.mime === "image/png") {
				// IHDR's interlace method: only adam7at67 is Adam7.
				expect(bytes[28]).toBe(name === "adam7at67" ? 1 : 0);
				expect(metadata.isProgressive).toBe(name === "adam7at67");
			}
			if (name === "png16at67" || name === "adam7at67") expect(metadata.depth).toBe("ushort");
			if (name === "adam7at67") expect(metadata.channels).toBe(4);
			if (name === "png67") {
				// Stored seeded noise: the first row is the seed's first 8192 RGBA pixels.
				expect(metadata.channels).toBe(4);
				const row = await sharp(bytes)
					.extract({ left: 0, top: 0, width: 8192, height: 1 })
					.raw()
					.toBuffer();
				expect(Buffer.compare(row, Buffer.from(noise(8192 * 4, 10)))).toBe(0);
			}
		}, 60_000);

		// The encoded-length limit is enforced by the download, before pixel verification.
		switch (g13bExpected[name].outcome) {
			case "download limit":
				break;
			case "saved":
				test("an 8192² PNG saves on the 8K profile", async () => {
					const bytes = await readFile(set.files[name].path);
					expect(await verifyImage(bytes, largeProfile)).toEqual({
						mime: "image/png",
						width: 8192,
						height: 8192,
					});
				}, 60_000);
				break;
			case "retrieval":
				test("an image past its classification bound keeps the retrieval outcome", async () => {
					const bytes = await readFile(set.files[name].path);
					const error = await verifyImage(bytes, largeProfile).catch((reason: unknown) => reason);
					expect(error).toBeInstanceOf(Error);
					expect(error).not.toHaveProperty("reason");
				}, 60_000);
				break;
			case "unsupported":
				test("a complete image outside the save bound is held as unsupported", async () => {
					const bytes = await readFile(set.files[name].path);
					await expect(verifyImage(bytes, largeProfile)).rejects.toMatchObject({
						reason: "unsupported-image",
					});
				}, 60_000);
		}
		if (name === "png16at67") {
			test("the standard profile refuses an 8192² PNG with the retrieval outcome", async () => {
				const bytes = await readFile(set.files[name].path);
				const error = await verifyImage(bytes).catch((reason: unknown) => reason);
				expect(error).toBeInstanceOf(Error);
				expect(error).not.toHaveProperty("reason");
			}, 60_000);
		}
	});
}

test("a regenerated 8K-profile fixture has the same SHA-256 and length", async () => {
	const names = ["overEncoded67", "jpegOver20"] as const;
	const first = await generateGalleryBounds(names);
	const again = await generateGalleryBounds(names);
	try {
		for (const name of names) {
			expect(again.files[name].sha256).toBe(first.files[name].sha256);
			expect(again.files[name].size).toBe(first.files[name].size);
		}
	} finally {
		await first.remove();
		await again.remove();
	}
}, 120_000);
