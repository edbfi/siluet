import { expect, test } from "bun:test";
import pageReviews from "../../../../scripts/media-catalog/sources/page-reviews.json";
import {
	galleryStatement,
	largeGalleryStatement,
	seriesTypeStatement,
} from "../image-studio/derived-review";
import {
	type GalleryProfile,
	galleryImageLimits,
	galleryMegapixels,
	galleryProfile,
	largeImageKeys,
	largeImageLimits,
	largeProfile,
	largeStatedPixels,
	standardProfile,
	statedPixels,
} from "./limits";

test("Review states Gallery's pixel limit in whole megapixels, read from the shared limit", () => {
	expect(galleryMegapixels).toBe(galleryImageLimits.pixels / 1_000_000);
	expect(galleryStatement).toBe(
		"Gallery saves images up to 20 megapixels. A completed billable image over that stays with the provider.",
	);
});

test("on the 8K profile, Review states PNG's and JPEG's and WebP's limits in whole megapixels (G13b)", () => {
	// Rounded down: 67,108,864 px is 67 megapixels, never more than Save accepts.
	expect(Math.floor(largeProfile.pngPixels / 1_000_000)).toBe(67);
	expect(Math.floor(largeProfile.pixels / 1_000_000)).toBe(20);
	expect(largeGalleryStatement).toBe(
		"Gallery saves PNG images up to 67 megapixels and JPEG and WebP images up to 20 megapixels. A completed billable image over its limit stays with the provider.",
	);
	// The Kling series saves PNG only (`kling-4-0-image.md:66`), so its one statement names PNG's
	// limit alone.
	expect(seriesTypeStatement).toBe(
		"PNG. Poyo.ai returns each panel as PNG, and Gallery saves only PNG panels, each up to 67 megapixels. Any other type stays in Jobs, and a completed billable panel over the limit stays with the provider.",
	);
});

test("Gallery's image limits are one pixel count, one edge and one encoded size", () => {
	expect(galleryImageLimits).toEqual({ pixels: 20_000_000, edge: 16_384, bytes: 80 * 1024 * 1024 });
	expect(Number.isInteger(galleryMegapixels)).toBe(true);
});

test("Poyo.ai's pinned Kling Image 4.0 page states 8K's size, PNG output and timing (G13b)", () => {
	const page = pageReviews.pages.find(
		(candidate) =>
			candidate.url === "https://docs.poyo.ai/api-manual/image-series/kling-4-0-image.md",
	);
	expect(page?.sha256).toBe("7231163a89a4e449de52dcb3230b5d4de7b9f205d901d58a25ce7d5a8c87fbe7");
	// No output-count review: one output stays with the row's own evidence.
	expect(page && "outputs" in page).toBe(false);
	const text = (page && "constraints" in page && page.constraints) as
		| Record<string, Record<string, string>>
		| false;
	const resolution = text ? text["kling-4.0-image"]?.resolution : undefined;
	for (const quote of [
		"PNG output.",
		"Images are returned in `files` as PNG.",
		"| `8K` | 8192×8192 at `1:1` | about 100 MB |",
		"one 8K image about 2.5 minutes",
	])
		expect(resolution).toContain(quote);
	expect(resolution).toContain("| `resolution` | Example output | Typical PNG file size |");
});

const MiB = 1024 * 1024;

test("the standard profile is G13's limits, deadlines and decode timeout, for every format", () => {
	expect(standardProfile).toEqual({
		pixels: 20_000_000,
		verificationPixels: 25_000_000,
		pngPixels: 20_000_000,
		pngVerificationPixels: 25_000_000,
		edge: 16_384,
		bytes: 80 * MiB,
		headersMs: 30_000,
		totalMs: 75_000,
		verifySeconds: 5,
	} satisfies GalleryProfile);
	expect(standardProfile).toMatchObject(galleryImageLimits);
});

test("the 8K profile raises PNG to 8192², the bytes to 257 MiB and the deadline to 241 s (G13b)", () => {
	expect(largeImageLimits).toEqual({
		pngPixels: 67_108_864,
		pngVerificationPixels: 83_886_080,
		bytes: 269_484_032,
		totalMs: 241_000,
		// Three times the slowest 8K verification in CI run 46455669213, 4,233 ms (budget.test.ts).
		verifySeconds: 13,
	});
	expect(largeProfile).toEqual({ ...standardProfile, ...largeImageLimits });
	// JPEG and WebP keep G13's 20 MP, and the edge stays.
	expect(largeProfile.pixels).toBe(standardProfile.pixels);
	expect(largeProfile.verificationPixels).toBe(standardProfile.verificationPixels);
	expect(largeProfile.edge).toBe(16_384);
	expect(largeProfile.pngVerificationPixels).toBe(largeProfile.pngPixels * 1.25);
	// Poyo.ai's pinned page: "| `8K` | 8192×8192 at `1:1` |".
	const page = pageReviews.pages.find((candidate) => candidate.url.endsWith("/kling-4-0-image.md"));
	const text = page && "constraints" in page ? JSON.stringify(page.constraints) : "";
	const [, width, height] = text.match(/`8K` \| (\d+)×(\d+) at `1:1`/) ?? [];
	expect(Number(width) * Number(height)).toBe(largeProfile.pngPixels);
});

test("each profile's deadline keeps the floor of 32 MiB in 30 s for its bytes", () => {
	for (const profile of [standardProfile, largeProfile])
		expect(profile.totalMs).toBeGreaterThanOrEqual(
			Math.ceil(profile.bytes / ((32 * MiB) / 30_000)),
		);
	expect(Math.ceil(largeProfile.bytes / ((32 * MiB) / 30_000))).toBe(240_938);
	expect(largeProfile.headersMs).toBe(30_000);
});

test("only Poyo.ai kling-4.0-image's three operations take the 8K profile, the series included (S9)", () => {
	const operations = ["text-to-image", "reference-image-edit", "sequential-image-set"] as const;
	expect(largeImageKeys).toEqual([
		{ provider: "poyo", model: "kling-4.0-image", operation: "text-to-image" },
		{ provider: "poyo", model: "kling-4.0-image", operation: "reference-image-edit" },
		{ provider: "poyo", model: "kling-4.0-image", operation: "sequential-image-set" },
	]);
	for (const operation of operations)
		expect(galleryProfile("poyo", "kling-4.0-image", operation)).toBe(largeProfile);
	for (const [provider, model, operation] of [
		["poyo", "seedream-5.5", "text-to-image"],
		["poyo", "seedream-5.5", null],
		["poyo", "kling-4.0-image", null],
		["poyo", "kling-4.0-long-image", "text-to-image"],
		["toapis", "kling-4.0-image", "text-to-image"],
		["toapis", "kling-image-4.0", "text-to-image"],
	] as const)
		expect(galleryProfile(provider, model, operation)).toBe(standardProfile);
});

test("Review's stated pixels are the pixels of the profile each job saves on", () => {
	for (const [provider, model, operation] of [
		["poyo", "kling-4.0-image", "text-to-image"],
		["poyo", "kling-4.0-image", "reference-image-edit"],
		["poyo", "kling-4.0-image", null],
		["poyo", "flux-dev", "text-to-image"],
		["toapis", "kling-4.0-image", "text-to-image"],
	] as const) {
		const { pixels, pngPixels } = galleryProfile(provider, model, operation);
		expect(statedPixels(provider, model, operation)).toEqual({ pixels, pngPixels });
	}
	expect(largeStatedPixels).toEqual({
		pixels: largeProfile.pixels,
		pngPixels: largeProfile.pngPixels,
	});
});
