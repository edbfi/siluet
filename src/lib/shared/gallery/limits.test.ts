import { expect, test } from "bun:test";
import pageReviews from "../../../../scripts/media-catalog/sources/page-reviews.json";
import { galleryStatement } from "../image-studio/derived-review";
import { galleryImageLimits, galleryMegapixels } from "./limits";

test("Review states Gallery's pixel limit in whole megapixels, read from the shared limit", () => {
	expect(galleryMegapixels).toBe(galleryImageLimits.pixels / 1_000_000);
	expect(galleryStatement).toBe(
		"Gallery saves images up to 20 megapixels. A completed billable image over that stays with the provider.",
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
	expect(page?.sha256).toBe("a6728387ab8f2a4f2d4350c2014af0cd7522348d6ff356049c93a71164901b86");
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
