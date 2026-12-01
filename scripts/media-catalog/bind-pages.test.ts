import { expect, test } from "bun:test";
import { failingModelPages, modelPage } from "../../tests/fixtures/poyo-model-page";
import { bindPage, modelPages, modelPageUrl } from "./bind-pages";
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
