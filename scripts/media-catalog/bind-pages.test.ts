import { expect, test } from "bun:test";
import { failingModelPages, modelPage } from "../../tests/fixtures/poyo-model-page";
import {
	bindHeldPage,
	bindPage,
	heldPages,
	modelPages,
	modelPageUrl,
	pageOperationsOf,
} from "./bind-pages";
import pageReviews from "./sources/page-reviews.json";

test("each model page carries its own hand-read note, as page-reviews.json records it", () => {
	const notes = Object.values(modelPages).map(({ note }) => note);
	expect(new Set(notes).size).toBe(notes.length);
	for (const [slug, { note }] of Object.entries(modelPages)) {
		expect(note).toStartWith("Output Schema read by hand: ");
		const recorded = pageReviews.pages.find((page) => page.url === modelPageUrl(slug));
		expect([slug, recorded?.note]).toEqual([slug, note]);
	}
});

test("a page that fails a one-output condition is refused, never recorded", () => {
	const entry = { models: ["example-model"], note: "Output Schema read by hand: a fixture." };
	expect(bindPage("example", entry, modelPage, "2026-11-29")).toMatchObject({
		url: modelPageUrl("example"),
		note: entry.note,
		outputSchema: { problems: [] },
	});
	for (const [name, body] of Object.entries(failingModelPages))
		expect(() => bindPage("example", entry, body, "2026-11-29"), name).toThrow(
			"fails a one-output condition",
		);
});

test("a page whose rows take frame operations records the frame modes' verdict and their sections (G8)", () => {
	const entry = { models: ["example-model"], note: "Output Schema read by hand: a fixture." };
	const page = bindPage("example", entry, modelPage, "2026-12-01", () => [
		"text-to-video",
		"first-frame-to-video",
	]);
	expect(page.outputSchema).toMatchObject({ problems: [], frames: [] });
	expect(Object.keys((page.outputs as Record<string, object>)["example-model"])).toEqual([
		"text-to-video",
		"first-frame-to-video",
	]);
	const textOnly = bindPage("example", entry, modelPage, "2026-12-01", () => ["text-to-video"]);
	expect(textOnly.outputSchema).toEqual({ sha256: textOnly.sha256, problems: [] });
});

test("a page whose rows take reference-to-video records reference mode's verdict and section (G8b)", () => {
	const entry = { models: ["example-model"], note: "Output Schema read by hand: a fixture." };
	const page = bindPage("example", entry, modelPage, "2026-12-03", () => [
		"text-to-video",
		"reference-to-video",
	]);
	expect(page.outputSchema).toEqual({ sha256: page.sha256, problems: [], references: [] });
	expect(Object.keys((page.outputs as Record<string, object>)["example-model"])).toEqual([
		"text-to-video",
		"reference-to-video",
	]);
});

test("the three Wan reference IDs bind their families' pages (G8b)", () => {
	for (const [slug, model] of [
		["wan-2-7-video", "wan2.7-reference-to-video"],
		["wan-3-0", "wan3.0-reference-to-video"],
		["wan-3-0-video-prime", "wan3.0-prime-reference-to-video"],
	] as const) {
		expect(modelPages[slug].models).toContain(model);
		expect(pageOperationsOf(model)).toEqual(["reference-to-video"]);
	}
	expect(pageOperationsOf("h3-max")).toEqual([
		"text-to-video",
		"first-frame-to-video",
		"first-and-last-frame-to-video",
		"reference-to-video",
	]);
});

test("a held page records its problems and an example that names no file, and no note (G8b)", () => {
	const body = modelPage.replace(
		'"file_url": "https://storage.example.test/clip.mp4",\n        "file_type": "video"',
		'"file_url": "",\n        "file_type": "file"',
	);
	const entry = { models: ["example-model"], note: "Output Schema read by hand: a fixture." };
	expect(() => bindPage("example", entry, body, "2026-12-03")).toThrow(
		"fails a one-output condition",
	);
	const page = bindHeldPage("example", entry, body, "2026-12-03", () => ["reference-to-video"]);
	expect(page).toMatchObject({
		url: modelPageUrl("example"),
		silent: {},
		examples: { "example-model": { "reference-to-video": "none" } },
		outputSchema: {
			problems: ["the example response's files array holds other than one video"],
			references: ["the example response's files array holds other than one video"],
		},
	});
	expect(page.outputs).toBeUndefined();
	// A held page's example must name no file: one that names a video is bound the ordinary way.
	expect(() => bindHeldPage("example", entry, modelPage, "2026-12-03")).toThrow("names a file");
});

test("Vidu Q4's page is held: its example names no file, and its reference key takes that example", () => {
	const recorded = pageReviews.pages.find((page) => page.url === modelPageUrl("vidu-q4"));
	expect(recorded).toMatchObject({
		examples: { "vidu-q4": { "reference-to-video": "none" } },
	});
	expect(recorded && "outputs" in recorded).toBe(false);
	expect(heldPages["vidu-q4"].models).toEqual(["vidu-q4"]);
});
