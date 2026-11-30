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
