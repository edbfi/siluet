import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import pageReviews from "../../../../../scripts/media-catalog/sources/page-reviews.json";
import poyoRows from "../../../shared/media-catalog/poyo-rows.json";
import {
	containerCheckDigest,
	exampleContainerProblem,
	exampleContainerReview,
	exampleContainerReviews,
	exampleContainerStatement,
} from "./example-containers";
import liteCheck from "./veo3.1-lite-official.check.json";

const pinned = (url: string) => pageReviews.pages.find((page) => page.url === url)?.sha256;
const [veo, omni] = exampleContainerReviews;
const veoIds = ["veo3.1-fast-official", "veo3.1-quality-official", "veo3.1-lite-official"];

describe("the WebM example holds lifted on documentation (owner decisions, 2026-12-10)", () => {
	test("each review covers the four rows whose bound example is WebM, and no other", () => {
		const webm = poyoRows.rows
			.filter((row) => Object.values(row.examples ?? {}).includes("webm"))
			.map((row) => row.model)
			.sort();
		expect(exampleContainerReviews.flatMap(({ models }) => models).sort()).toEqual(webm);
		expect(webm).toEqual(["omni-flash", ...veoIds].sort());
	});

	test("each binds the model page Siluet pins now, whose example names the WebM file", () => {
		for (const review of exampleContainerReviews) {
			expect(review.example.sha256).toBe(String(pinned(review.example.url)));
			expect(review.reviewed).toBe("2026-12-10");
			const page = pageReviews.pages.find(({ url }) => url === review.example.url);
			expect(page && "note" in page && page.note).toContain(review.example.file);
		}
		// The Veo docs page is a reviewed REST page at the same digest.
		expect(pinned(veo.docs.url)).toBe(veo.docs.sha256);
	});

	test("Google states MP4 for each Veo 3.1 ID; Omni Flash's maker and container are unstated", () => {
		expect(veo.stated?.maker).toBe("Google");
		const [vertex] = veo.stated?.sources ?? [];
		expect(vertex.quote).toBe("Supported MIME types: video/mp4");
		expect(vertex.sections.map(({ from }) => from)).toEqual([
			"Model ID veo-3.1-generate-001",
			"Model ID veo-3.1-fast-generate-001",
			"Model ID veo-3.1-lite-generate-001",
		]);
		expect(omni.stated).toBeNull();
		expect(omni.checks).toEqual([]);
	});

	test("Lite's check returned an MP4 and binds its record", () => {
		const [check] = veo.checks;
		expect(check).toEqual({
			model: "veo3.1-lite-official",
			record: containerCheckDigest(liteCheck),
			clip: liteCheck.file.sha256,
			container: "mp4",
		});
		expect(liteCheck.file.container).toBe("MP4 (ftyp isom), not WebM");
		expect(liteCheck.download.contentType).toBe("video/mp4");
	});

	test("a re-pinned page, another container, another model or an edited check keeps the hold", () => {
		for (const model of [...veoIds, "omni-flash"])
			expect(exampleContainerReview(model, "webm", pinned)).toBeDefined();
		expect(exampleContainerReview("veo3.1-lite-official", "mov", pinned)).toBeUndefined();
		expect(exampleContainerReview("vidu-q4", "none", pinned)).toBeUndefined();
		expect(exampleContainerReview("omni-flash", "webm", () => "0".repeat(64))).toBeUndefined();
		expect(exampleContainerProblem(veo, "omni-flash", "webm", veo.example.sha256)).toBe(
			"the review covers another model or container",
		);
		const edited = { ...liteCheck, file: { ...liteCheck.file, brand: "qt  " } };
		expect(
			exampleContainerProblem(veo, "veo3.1-lite-official", "webm", veo.example.sha256, [edited]),
		).toBe("a cited check does not show its MP4");
		const rebound = {
			...veo,
			checks: [{ ...veo.checks[0], record: containerCheckDigest(edited) }],
		};
		expect(
			exampleContainerProblem(rebound, "veo3.1-lite-official", "webm", veo.example.sha256, [
				edited,
			]),
		).toBe("a cited check does not show its MP4");
	});

	test("Review states what each model's documentation and check show", () => {
		const tail =
			"If Poyo.ai returns another format, Gallery saves nothing, and Poyo.ai may still charge for it.";
		const head =
			"Poyo.ai does not state this model's file format, and its example output is a WebM file.";
		const google =
			"Google documents MP4 for this model family, but Poyo.ai does not confirm that its route returns Google's file.";
		expect(exampleContainerStatement(omni, "omni-flash")).toBe(`${head} ${tail}`);
		expect(exampleContainerStatement(veo, "veo3.1-fast-official")).toBe(
			`${head} ${google} ${tail}`,
		);
		expect(exampleContainerStatement(veo, "veo3.1-lite-official")).toBe(
			`${head} Siluet's check of this model on 2026-12-09 returned an MP4. ${google} ${tail}`,
		);
		// The server rows bind it; the browser's composer projection never carries it.
		const server = readFileSync(new URL("./video-queue.json", import.meta.url), "utf8");
		const browser = readFileSync(
			new URL("../../../shared/media-catalog/poyo-video-queue.json", import.meta.url),
			"utf8",
		);
		expect(server).toContain(`"outputNote":"${head} ${tail}"`);
		expect(browser).not.toContain("outputNote");
	});
});
