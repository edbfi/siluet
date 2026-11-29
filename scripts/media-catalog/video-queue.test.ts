import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import { outputNotes } from "../../src/lib/shared/media-catalog/rules";
import { modelPages, modelPageUrl, shapeQuote } from "./bind-pages";
import { coverage } from "./coverage";
import {
	type DerivedRow,
	deriveRow,
	deriveRows,
	type LedgerRow,
	pinned,
	type RowSources,
} from "./derive";
import { holdSentences } from "./holds";
import { pickerRows, reviewOnlyReason } from "./picker";
import { queueProjection, queueRow, renderVideoQueue, videoQueuePath } from "./queue";
import catalogSource from "./sources/poyo-ec73207.json";
import { queueRowOffered } from "./verified";

const rows = deriveRows();
const row = (model: string) => rows.find((candidate) => candidate.model === model) as DerivedRow;
const projection = queueProjection(rows);
const queued = projection.rows.filter((entry) => entry.key.operation === "text-to-video");
const pending = (model: string) =>
	projection.pending.find((entry) => entry.model === model && entry.operation === "text-to-video")
		?.reason;
const derive = (model: string, changes: Partial<RowSources>) =>
	deriveRow(
		ledger.providers.poyo.rows.find((candidate) => candidate.ids.includes(model)) as LedgerRow,
		model,
		catalogSource.entries.find((entry) => entry.model_id === model) as never,
		{ ...pinned, ...changes },
	);

describe("one output per request: per-row model-page evidence", () => {
	const pages = pinned.pages ?? {};
	const notes = outputNotes.filter((note) => note.operation === "text-to-video");
	test("33 page entries on 27 pages, 32 notes quoting one section verbatim", () => {
		const entries = Object.entries(modelPages).flatMap(([slug, models]) =>
			models.map((model) => ({ url: modelPageUrl(slug), model })),
		);
		expect(Object.keys(modelPages)).toHaveLength(27);
		expect(entries).toHaveLength(33);
		expect(notes).toHaveLength(32);
		for (const { url, model } of entries) {
			const section = pages[url]?.outputs[model]?.["text-to-video"];
			expect(pages[url]?.outputSchema).toEqual({ sha256: pages[url]?.sha256, problems: [] });
			if (model === "h3-max") {
				expect(notes.some((note) => note.model === model)).toBe(false);
				continue;
			}
			const note = notes.find((candidate) => candidate.model === model);
			expect(note?.shape).toBe(shapeQuote);
			expect(section).toContain(note?.quote as string);
			expect(section).toContain(shapeQuote);
			expect(note?.quote).toMatch(/^"files": \[\s*\{[^\]]*"file_type": "video"\s*\}\s*\]$/);
			expect(row(model).counts?.["text-to-video"]).toBeNull();
		}
	});
	test("h3-max keeps its shipped one-output path, with its page entry and no note", () => {
		expect(row("h3-max").counts).toBeUndefined();
		expect(row("h3-max").outputPending).toBeUndefined();
		expect(pages[modelPageUrl("minimax-h3-max")]?.outputs["h3-max"]).toBeDefined();
	});
	test("a changed page, a note without shape or a failed or stale verdict leaves the row pending", () => {
		const url = modelPageUrl("wan-3-0");
		const page = pages[url];
		const model = "wan3.0-text-to-video";
		const reason = (changes: Partial<RowSources>) =>
			derive(model, changes).outputPending?.["text-to-video"];
		expect(reason({})).toBeUndefined();
		expect(reason({ pages: { ...pages, [url]: { ...page, sha256: "0".repeat(64) } } })).toBe(
			"no evidence of one output",
		);
		expect(
			reason({
				outputNotes: (pinned.outputNotes ?? []).map((note) =>
					note.model === model ? { ...note, shape: undefined } : note,
				),
			}),
		).toBe("no evidence of one output: the note quotes no response shape from its section");
		expect(
			reason({
				pages: {
					...pages,
					[url]: { ...page, outputSchema: { sha256: page.sha256, problems: ["x"] } },
				},
			}),
		).toBe("no evidence of one output: x");
		expect(
			reason({
				pages: {
					...pages,
					[url]: { ...page, outputSchema: { sha256: "1".repeat(64), problems: [] } },
				},
			}),
		).toBe("no evidence of one output: the page's Output Schema is not checked at its pinned hash");
		const { outputSchema: _, ...unchecked } = page;
		expect(reason({ pages: { ...pages, [url]: unchecked } })).toBe(
			"no evidence of one output: the page's Output Schema is not checked at its pinned hash",
		);
	});
	test("the nine closed-absent rows are evaluated on text-to-video", () => {
		for (const model of [
			"flux-3-max/text-to-video",
			"gemini-omni-1.1-flash",
			"gemini-omni-1.2-flash",
			"kling-4.0-flash",
			"ltx-2.5-fast",
			"ltx-2.5-pro",
			"pixverse-v6-max",
			"seedance-2.5",
			"seedance-2.5-flash",
		]) {
			expect(row(model).d4.d4).toBe("closed-absent");
			expect(row(model).counts?.["text-to-video"]).toBeNull();
		}
	});
});

describe("the video queue projection", () => {
	test("rows using only prompt, enum and integer duration queue; the rest name their reason", () => {
		expect(queued.map((entry) => entry.key.model).sort()).toEqual([
			"gemini-omni-1.1-flash",
			"gemini-omni-1.2-flash",
			"grok-imagine-video-1.5",
			"h3-max-turbo",
			"kling-4.0-flash",
			"omni-flash",
			"veo3.1-fast",
			"veo3.1-lite",
			"veo3.1-quality",
		]);
		expect(pending("ltx-2.5-fast")).toBe("class not yet qualified: boolean");
		expect(pending("ltx-2.5-pro")).toBe("class not yet qualified: boolean");
		expect(pending("wan3.0-text-to-video")).toBe("class not yet qualified: boolean");
		expect(pending("happy-horse")).toBe("class not yet qualified: optional seed");
		expect(pending("wan2.5-text-to-video")).toBe("class not yet qualified: free text");
		for (const model of ["gemini-omni-1.2-flash", "kling-4.0-flash", "ltx-2.5-fast"])
			for (const operation of row(model).operations.filter((op) => op !== "text-to-video"))
				expect(row(model).operationPending?.[operation]).toEqual([
					"schema uses x-server-validation",
				]);
	});
	test("closed-absent text-to-video projects through queueingD4, omitting the D4 field", () => {
		const closed = queued.filter((entry) => entry.d4.d4 === "closed-absent");
		expect(closed.map((entry) => entry.key.model).sort()).toEqual([
			"gemini-omni-1.1-flash",
			"gemini-omni-1.2-flash",
			"kling-4.0-flash",
		]);
		expect(
			projection.rows.filter(
				(entry) =>
					entry.d4.d4 === "closed-absent" &&
					entry.key.operation.endsWith("video") &&
					entry.key.operation !== "text-to-video",
			),
		).toEqual([]);
	});
	test("a text-to-video row sends no references and carries its Save limit, prompt and cells", () => {
		for (const entry of queued) {
			expect(entry.references).toBeUndefined();
			expect(entry.gallery).toBeUndefined();
			expect(entry.save?.basis).toBe("provider");
			expect(entry.prompt.maxBytes).toBeGreaterThanOrEqual(entry.prompt.max);
		}
		const veo = queued.find((entry) => entry.key.model === "veo3.1-lite");
		expect(veo?.save?.seconds).toBe(8);
		expect(veo?.prompt).toMatchObject({ max: 4000, maxBytes: 4000, documented: false });
		expect(
			veo?.cells?.held.map(({ cell, state }) => [cell.resolution, cell.aspect_ratio, state]),
		).toEqual([
			["4k", "16:9", "pending"],
			["4k", "9:16", "unknown"],
		]);
	});
	test("a free-text field maps to its byte limit", () => {
		expect(
			queueRowOffered({
				...queued[0],
				fields: [{ wire: "negative_prompt", kind: "free-text", maxBytes: 4000, optional: true }],
			}).negative_prompt,
		).toEqual({ maxBytes: 4000 });
	});
	test("each conditional row stays frame-held without a recorded vendor bound", () => {
		const bound = {
			source: { url: "https://example.test/bound", accessedAt: "2026-11-29", quote: "bound" },
		};
		for (const model of ["runway-gen-4.5", "wan2.6-text-to-video", "seedance-1.0-pro"]) {
			expect(queueRow(row(model), "text-to-video")).toBe(holdSentences.frame);
			expect(reviewOnlyReason(row(model))).toBe(holdSentences.frame);
			expect(queued.some((entry) => entry.key.model === model)).toBe(false);
			const key = coverage({ rows }).items.find(
				(item) => item.model === model && item.operation === "text-to-video" && !item.option,
			);
			expect(key).toMatchObject({ state: "unknown", question: 11 });
		}
		// With a recorded bound, seedance-1.0-pro queues (1080p held over the caps); the other two
		// stay at their class refusal until T8.
		const records = {
			bounds: [
				{ model: "seedance-1.0-pro", tier: "720p", edge: 1504, area: 962_560, ...bound },
				{ model: "seedance-1.0-pro", tier: "1080p", edge: 2176, area: 2_088_960, ...bound },
				{ model: "wan2.6-text-to-video", tier: "720p", edge: 1280, area: 921_600, ...bound },
				{ model: "wan2.6-text-to-video", tier: "1080p", edge: 1920, area: 2_073_600, ...bound },
				{ model: "runway-gen-4.5", tier: null, edge: 1584, area: 921_600, ...bound },
			],
		};
		const seedance = queueRow(row("seedance-1.0-pro"), "text-to-video", records);
		expect(typeof seedance).toBe("object");
		expect(
			typeof seedance === "object" && seedance.cells?.held.map(({ cell }) => cell.resolution),
		).toEqual(["1080p"]);
		expect(queueRow(row("wan2.6-text-to-video"), "text-to-video", records)).toBe(
			"class not yet qualified: boolean",
		);
		expect(queueRow(row("runway-gen-4.5"), "text-to-video", records)).toBe(
			"class not yet qualified: optional seed",
		);
	});
	test("the projection is written byte for byte and stays out of client chunks", () => {
		expect(readFileSync(videoQueuePath, "utf8")).toBe(renderVideoQueue(rows));
		// The browser reads only the projection, never the server's schemas.
		expect(readFileSync(videoQueuePath, "utf8")).not.toContain('"schemas"');
	});
});

describe("the picker with the video composer (T7)", () => {
	const picker = pickerRows(rows);
	const reason = (model: string) => picker.find((entry) => entry.model === model)?.reason;
	test("each projected video row queues its text-to-video, and no video row reads an image reason", () => {
		expect(
			picker
				.filter((entry) => entry.media === "video" && entry.queue)
				.map(({ model, queue }) => [model, queue]),
		).toEqual(
			[
				...new Set(
					queueProjection(rows)
						.rows.filter(({ key }) => key.operation === "text-to-video")
						.map(({ key }) => key.model),
				),
			].map((model) => [model, ["text-to-video"]]),
		);
		for (const entry of picker.filter((candidate) => candidate.media === "video")) {
			expect(entry.reason).not.toContain("returns one image");
			expect(entry.reason).not.toContain("(G4)");
		}
		expect(reason("ltx-2.5-fast")).toBe("its boolean options are not qualified yet (G7)");
		// Their other operations keep x-server-validation, which names the reason (R4.4, R5.2).
		const forms = "Poyo.ai's input schema uses forms Siluet does not read yet";
		expect(reason("gemini-omni-1.2-flash")).toBe(forms);
		expect(reason("kling-4.0-flash")).toBe(forms);
		expect(reason("grok-imagine")).toBe(holdSentences.frame);
		expect(reason("wan2.2-text-to-video-fast")).toBe(holdSentences.save);
		expect(reason("kling-1.6/pro")).toBe(holdSentences.frame);
	});
	test("a video row without one-output evidence and without a hold reads 'returns one video'", () => {
		const injected = {
			...row("veo3.1-fast"),
			counts: undefined,
			outputPending: { "text-to-video": "no evidence of one output" },
		};
		expect(reviewOnlyReason(injected)).toBe("Poyo.ai does not document that it returns one video");
	});
});

test("a re-pin adding 1:1 to veo3.1-lite adds three held items and offers none of them", () => {
	const offered = (candidate: DerivedRow[]) => {
		const projected = queueProjection(candidate).rows.filter(
			(entry) => entry.key.operation === "text-to-video",
		);
		return projected.map((entry) => ({
			key: entry.key,
			offered: queueRowOffered(entry),
			cells: entry.cells,
		}));
	};
	const fixture = rows.map((candidate) =>
		candidate.model === "veo3.1-lite"
			? {
					...candidate,
					options: candidate.options.map((option) =>
						option.field === "aspect_ratio"
							? { ...option, domain: { values: [...(option.domain.values ?? []), "1:1"] } }
							: option,
					),
				}
			: candidate,
	);
	// The composer is unchanged: the re-pin documents values it does not offer.
	const contract = offered(rows);
	const before = coverage({ rows, contract });
	const after = coverage({ rows: fixture, contract });
	const veo = (result: typeof before) =>
		result.items.filter(
			(item) => item.model === "veo3.1-lite" && item.operation === "text-to-video",
		);
	const added = veo(after).filter(
		(item) => !veo(before).some((other) => JSON.stringify(other) === JSON.stringify(item)),
	);
	expect(added.map(({ option, values, state }) => [option, values, state])).toEqual([
		["aspect_ratio × resolution", '"1:1" × "720p"', "pending"],
		["aspect_ratio × resolution", '"1:1" × "1080p"', "pending"],
		["aspect_ratio × resolution", '"1:1" × "4k"', "pending"],
	]);
	expect(after.tagBlocking).toBe(before.tagBlocking + 3);
});
