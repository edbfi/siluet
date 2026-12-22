// One output per request on an image row, from its own Poyo.ai model page: the example response's
// one image and the response shape, under the image modes' prose (catalog engine spec, "A model
// page's result example").
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import ledger from "../../docs/media-catalog.v1.json";
import { outputNotes } from "../../src/lib/server/providers/poyo/catalog/outputs";
import { imageModelPage } from "../../tests/fixtures/poyo-model-page";
import {
	bindImagePage,
	imageOperationsOf,
	imagePages,
	modelPageUrl,
	shapeQuote,
} from "./bind-pages";
import { deriveRow, type LedgerRow, pinned, type RowSources } from "./derive";
import catalogSource from "./sources/poyo-51e1b35.json";

const edit = "reference-image-edit";
const derive = (model: string, changes: Partial<RowSources> = {}) =>
	deriveRow(
		ledger.providers.poyo.rows.find((candidate) => candidate.ids.includes(model)) as LedgerRow,
		model,
		catalogSource.entries.find((entry) => entry.model_id === model) as never,
		{ ...pinned, ...changes },
	);
const pages = pinned.pages ?? {};
const url = modelPageUrl("seedream-5-0-pro");
const apiPage = "https://docs.poyo.ai/api-manual/image-series/seedream-5-0-pro.md";

describe("Seedream 5.0 Pro's model page", () => {
	test("binds one note per row, each quoting the one example image and the response shape", () => {
		expect(imagePages["seedream-5-0-pro"]?.reviewedSha256).toBe(pages[url]?.sha256);
		expect(imageOperationsOf("seedream-5.0-pro")).toEqual(["text-to-image"]);
		expect(imageOperationsOf("seedream-5.0-pro-edit")).toEqual([edit]);
		const notes = outputNotes.filter(
			(note) => note.source.kind === "page" && note.source.url === url,
		);
		expect(notes.map(({ model, operation }) => [model, operation])).toEqual([
			["seedream-5.0-pro", "text-to-image"],
			["seedream-5.0-pro-edit", edit],
		]);
		for (const note of notes) {
			expect(note.shape).toBe(shapeQuote);
			expect(note.quote).toMatch(/^"files": \[\s*\{[^\]]*"file_type": "image"\s*\}\s*\]$/);
			expect(pages[url]?.outputs[note.model]?.[note.operation]).toContain(note.quote);
		}
		expect(pages[url]?.outputSchema).toMatchObject({ problems: [], edits: [], media: "image" });
		expect(derive("seedream-5.0-pro").counts).toEqual({ "text-to-image": null });
		expect(derive("seedream-5.0-pro-edit").counts).toEqual({ [edit]: null });
	});

	test("a changed page, a video verdict, an unchecked edit or an edit problem leaves the row pending", () => {
		const page = pages[url];
		if (!page?.outputSchema) throw new Error("no Seedream 5.0 Pro page review");
		const verdict = page.outputSchema;
		const reason = (model: string, operation: string, changes: Partial<RowSources>) =>
			derive(model, changes).outputPending?.[operation];
		// The API page's silent review names the reason first, so the conditions read without it.
		const { [apiPage]: silentPage, ...others } = pages;
		expect(silentPage?.outputs["seedream-5.0-pro"]?.["text-to-image"]).toBe("silent");
		const withVerdict = (outputSchema: typeof verdict) => ({
			pages: { ...others, [url]: { ...page, outputSchema } },
		});
		expect(reason("seedream-5.0-pro", "text-to-image", {})).toBeUndefined();
		expect(
			reason("seedream-5.0-pro", "text-to-image", {
				pages: { ...pages, [url]: { ...page, sha256: "0".repeat(64) } },
			}),
		).toBe("no evidence of one output (page reviewed, silent)");
		const { media: _, ...video } = verdict;
		expect(reason("seedream-5.0-pro", "text-to-image", withVerdict(video))).toBe(
			"no evidence of one output: the page's Output Schema is not checked for one image",
		);
		const { edits: __, ...noEdits } = verdict;
		expect(reason("seedream-5.0-pro-edit", edit, withVerdict(noEdits))).toBe(
			"no evidence of one output: the page's edit prose is not checked",
		);
		expect(reason("seedream-5.0-pro-edit", edit, withVerdict({ ...verdict, edits: ["x"] }))).toBe(
			"no evidence of one output: x",
		);
		// A text-to-image problem holds the edit too, as text-mode prose holds the frame modes.
		expect(
			reason("seedream-5.0-pro-edit", edit, withVerdict({ ...verdict, problems: ["y"] })),
		).toBe("no evidence of one output: y");
		expect(
			reason("seedream-5.0-pro", "text-to-image", withVerdict({ ...verdict, edits: ["x"] })),
		).toBeUndefined();
	});

	test("a video page's note never binds an image row, nor an image page's a video row", () => {
		const wan = modelPageUrl("wan-3-0");
		const wanPage = pages[wan];
		if (!wanPage?.outputSchema) throw new Error("no Wan 3.0 page review");
		const changes = {
			pages: {
				...pages,
				[wan]: { ...wanPage, outputSchema: { ...wanPage.outputSchema, media: "image" as const } },
			},
		};
		expect(derive("wan3.0-text-to-video", changes).outputPending?.["text-to-video"]).toBe(
			"no evidence of one output: the page's Output Schema is checked for images, not video",
		);
	});
});

describe("binding an image page", () => {
	const entry = {
		models: ["example-image", "example-image-edit"],
		note: "Output Schema read by hand: a fixture.",
		reviewed: { "Example Image Multiple Images:": "It labels a request that sends no count." },
		reviewedSha256: createHash("sha256").update(imageModelPage).digest("hex"),
	};
	const operationsOf = (model: string) => (model.endsWith("-edit") ? [edit] : ["text-to-image"]);
	test("records both modes' verdicts, the image marker and the reviewed sentences", () => {
		const page = bindImagePage("example-image", entry, imageModelPage, "2026-12-08", operationsOf);
		expect(page.outputSchema).toMatchObject({
			problems: [],
			edits: [],
			media: "image",
			reviewed: entry.reviewed,
		});
		expect(Object.keys(page.outputs as object)).toEqual(entry.models);
	});
	test("refuses a page whose unreviewed sentence promises several images, or whose review is stale", () => {
		const { reviewed: _, ...unreviewed } = entry;
		expect(() =>
			bindImagePage("example-image", unreviewed, imageModelPage, "2026-12-08", operationsOf),
		).toThrow("fails a one-output condition");
		const stale = { ...entry, reviewed: { "A sentence the page lacks.": "x", ...entry.reviewed } };
		expect(() =>
			bindImagePage("example-image", stale, imageModelPage, "2026-12-08", operationsOf),
		).toThrow("no longer carries");
		// A request that now sends a count under the reviewed label is new text: the review must be
		// read again before the page binds.
		const counted = imageModelPage.replace(
			'{"prompt": "A poster"}',
			'{"prompt": "A poster", "number_of_images": 4}',
		);
		expect(counted).not.toBe(imageModelPage);
		expect(() =>
			bindImagePage("example-image", entry, counted, "2026-12-08", operationsOf),
		).toThrow("changed since its sentences were reviewed");
	});
});
