import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import pageReviews from "../../../../../scripts/media-catalog/sources/page-reviews.json";
import poyoRows from "../../../shared/media-catalog/poyo-rows.json";
import {
	containerCheckDigest,
	exampleContainerCheckScope,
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

	test("Google states MP4 for each Veo 3.1 ID and for Gemini Omni, which Poyo.ai names as Omni Flash's model", () => {
		expect(veo.stated?.maker).toBe("Google");
		const [vertex] = veo.stated?.sources ?? [];
		expect(vertex.quote).toBe("Supported MIME types: video/mp4");
		// Each ID is read under its own heading, up to the next model's, by its modalities, its
		// capabilities and its MIME line alone.
		expect(vertex.sections.map(({ within, from }) => `${within?.from} › ${from}`)).toEqual(
			["veo-3.1-generate-001", "veo-3.1-fast-generate-001", "veo-3.1-lite-generate-001"].flatMap(
				(id) => [
					`Model ID ${id} › Modalities`,
					`Model ID ${id} › Capabilities`,
					`Model ID ${id} › Supported MIME types`,
				],
			),
		);
		for (const { within } of vertex.sections) expect(within?.to).toBe("Model ID ");
		// Veo 3.1 and Fast cover every operation. Lite's page contradicts itself on image input
		// (Modalities "Image Not supported" against its capabilities), so it covers text alone.
		const every = [
			"text-to-video",
			"first-frame-to-video",
			"first-and-last-frame-to-video",
			"reference-to-video",
		];
		expect(vertex.operations).toEqual({
			"veo3.1-quality-official": every,
			"veo3.1-fast-official": every,
			"veo3.1-lite-official": ["text-to-video"],
		});
		expect(vertex.covers).toContain("Image Not supported");
		// The Veo IDs name their model, so no Poyo.ai page needs to.
		expect(veo.stated?.named).toBeUndefined();
		expect(omni.stated?.maker).toBe("Google");
		expect(omni.stated?.named).toMatchObject({
			url: "https://poyo.ai/models/omni-flash",
			quote: "Omni Flash is commonly used to refer to Google's Gemini Omni Flash.",
		});
		const [gemini] = omni.stated?.sources ?? [];
		expect(gemini.url).toBe(
			"https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/video/generate-videos-from-text",
		);
		expect(gemini.quote).toContain("&quot;mime_type&quot;: &quot;video/mp4&quot;");
		expect(gemini.sections.map(({ from, to }) => [from, to])).toEqual([
			[
				"The following models support generating video from a text prompt:",
				"Veo Click to expand supported models",
			],
			[
				"When you configure &quot;delivery&quot;: &quot;uri&quot;",
				"For more information about using Gemini Omni",
			],
			["OUTPUT_RESOLUTION", "DURATION"],
		]);
		// Google's page is about text to video alone, so it covers no frame or reference key.
		expect(gemini.operations).toEqual({ "omni-flash": ["text-to-video"] });
		// Poyo.ai's page is read by its FAQ sentence and its comparison table's Provider row.
		expect(omni.stated?.named?.sections.map(({ from }) => from)).toEqual([
			"Omni Flash is commonly used to refer to",
			"Provider Google Gemini Omni",
		]);
		// What each statement covers is recorded beside it, delivery modes and tiers included.
		expect(gemini.covers).toStartWith("Text to video by inline delivery");
		expect(gemini.covers).toContain("720p");
		for (const source of [vertex, gemini]) expect(source.covers.length).toBeGreaterThan(0);
		expect(omni.checks).toEqual([]);
	});

	test("Lite's check returned an MP4 and binds its record", () => {
		const [check] = veo.checks;
		expect(check).toEqual({
			model: "veo3.1-lite-official",
			operation: "text-to-video",
			record: containerCheckDigest(liteCheck),
			clip: liteCheck.file.sha256,
			container: "mp4",
		});
		expect(liteCheck.file.container).toBe("MP4 (ftyp isom), not WebM");
		expect(liteCheck.download.contentType).toBe("video/mp4");
		// Its request sent no image, so it covers text to video alone.
		expect(Object.keys(liteCheck.request.body.input).sort()).toEqual(
			["aspect_ratio", "duration", "prompt", "resolution", "sound"].sort(),
		);
	});

	test("a re-pinned page, another container, another model or an edited check keeps the hold", () => {
		const text = "text-to-video";
		for (const model of [...veoIds, "omni-flash"])
			expect(exampleContainerReview(model, text, "webm", pinned)).toBeDefined();
		expect(exampleContainerReview("veo3.1-lite-official", text, "mov", pinned)).toBeUndefined();
		expect(exampleContainerReview("vidu-q4", text, "none", pinned)).toBeUndefined();
		expect(
			exampleContainerReview("omni-flash", text, "webm", () => "0".repeat(64)),
		).toBeUndefined();
		expect(exampleContainerProblem(veo, "omni-flash", text, "webm", veo.example.sha256)).toBe(
			"the review covers another model or container",
		);
		const edited = { ...liteCheck, file: { ...liteCheck.file, brand: "qt  " } };
		expect(
			exampleContainerProblem(veo, "veo3.1-lite-official", text, "webm", veo.example.sha256, [
				edited,
			]),
		).toBe("a cited check does not show its MP4");
		const rebound = {
			...veo,
			checks: [{ ...veo.checks[0], record: containerCheckDigest(edited) }],
		};
		expect(
			exampleContainerProblem(rebound, "veo3.1-lite-official", text, "webm", veo.example.sha256, [
				edited,
			]),
		).toBe("a cited check does not show its MP4");
		// A check whose request sent an image is not a text-to-video check.
		const framed = {
			...liteCheck,
			request: {
				...liteCheck.request,
				body: {
					...liteCheck.request.body,
					input: { ...liteCheck.request.body.input, image_urls: ["https://REDACTED"] },
				},
			},
		};
		expect(
			exampleContainerProblem(
				{ ...veo, checks: [{ ...veo.checks[0], record: containerCheckDigest(framed) }] },
				"veo3.1-lite-official",
				text,
				"webm",
				veo.example.sha256,
				[framed],
			),
		).toBe("a cited check does not show its MP4");
	});

	test("each source and check lifts only the operations it covers", () => {
		const frames = ["first-frame-to-video", "first-and-last-frame-to-video"];
		// Google's Veo page covers every Veo 3.1 and Fast operation Poyo.ai offers.
		for (const model of ["veo3.1-fast-official", "veo3.1-quality-official"])
			for (const operation of frames)
				expect(exampleContainerReview(model, operation, "webm", pinned)).toBe(veo);
		// Lite's frame keys keep their WebM hold until Google's page agrees with itself on image input.
		for (const operation of frames) {
			expect(
				exampleContainerReview("veo3.1-lite-official", operation, "webm", pinned),
			).toBeUndefined();
			expect(
				exampleContainerProblem(veo, "veo3.1-lite-official", operation, "webm", veo.example.sha256),
			).toBe("no source or check covers the operation");
		}
		expect(
			exampleContainerReview("veo3.1-fast-official", "reference-to-video", "webm", pinned),
		).toBe(veo);
		// Google's Gemini Omni statement is about text to video, so Omni Flash's image keys stay held.
		for (const operation of ["first-frame-to-video", "reference-to-video"]) {
			expect(exampleContainerReview("omni-flash", operation, "webm", pinned)).toBeUndefined();
			expect(
				exampleContainerProblem(omni, "omni-flash", operation, "webm", omni.example.sha256),
			).toBe("no source or check covers the operation");
		}
		// Without Google's Veo page, Lite's check would still lift its text key alone.
		const checkOnly = { ...veo, stated: null };
		expect(
			exampleContainerProblem(
				checkOnly,
				"veo3.1-lite-official",
				"text-to-video",
				"webm",
				veo.example.sha256,
			),
		).toBeNull();
		expect(
			exampleContainerProblem(
				checkOnly,
				"veo3.1-lite-official",
				"first-frame-to-video",
				"webm",
				veo.example.sha256,
			),
		).toBe("no source or check covers the operation");
	});

	test("Review states what each model's documentation and check show", () => {
		const tail =
			"If Poyo.ai returns another format, Gallery saves nothing, and Poyo.ai may still charge for it.";
		const head =
			"Poyo.ai does not state this model's file format, and its example output is a WebM file.";
		const google =
			"Google documents MP4 for this model family, but Poyo.ai does not confirm that its route returns Google's file.";
		// Omni Flash's sentence goes only as far as Poyo.ai's naming and Google's inline delivery.
		const gemini =
			"Poyo.ai's page says Omni Flash commonly refers to Google's Gemini Omni Flash, and Google documents MP4 for that model's inline delivery; Poyo.ai does not confirm which model ID or delivery its route uses, or that it returns Google's file.";
		const text = "text-to-video";
		expect(exampleContainerStatement(omni, "omni-flash", text)).toBe(`${head} ${gemini} ${tail}`);
		expect(exampleContainerStatement(veo, "veo3.1-fast-official", text)).toBe(
			`${head} ${google} ${tail}`,
		);
		const lite = `${head} Siluet's check of this model on 2026-12-09, one 4-second 720p 16:9 text-to-video request without sound, returned an MP4. ${google} ${tail}`;
		expect(exampleContainerStatement(veo, "veo3.1-lite-official", text)).toBe(lite);
		// Fast's frame keys cite Google's page alone: no check ran them.
		expect(exampleContainerStatement(veo, "veo3.1-fast-official", "first-frame-to-video")).toBe(
			`${head} ${google} ${tail}`,
		);
		// Only Lite's check scopes its own path sentence: H3 Max stays the family's representative.
		expect(exampleContainerCheckScope(veo, "veo3.1-lite-official", text)).toBe(
			"This model's options were not tested individually. Siluet checked only its file format, on one 4-second 720p 16:9 text-to-video request without sound.",
		);
		expect(
			exampleContainerCheckScope(veo, "veo3.1-lite-official", "first-frame-to-video"),
		).toBeUndefined();
		expect(exampleContainerCheckScope(veo, "veo3.1-fast-official", text)).toBeUndefined();
		expect(exampleContainerCheckScope(omni, "omni-flash", text)).toBeUndefined();
		// The server rows bind it; the browser's composer projection never carries it.
		const server = readFileSync(new URL("./video-queue.json", import.meta.url), "utf8");
		const browser = readFileSync(
			new URL("../../../shared/media-catalog/poyo-video-queue.json", import.meta.url),
			"utf8",
		);
		expect(server).toContain(`"outputNote":"${head} ${google} ${tail}"`);
		expect(server).toContain(`"outputNote":"${head} ${gemini} ${tail}"`);
		expect(server).toContain(`"outputNote":"${lite}"`);
		expect(server).toContain(`"samePathNote":"This model's options were not tested individually.`);
		expect(browser).not.toContain("outputNote");
		expect(browser).not.toContain("samePathNote");
	});
});
