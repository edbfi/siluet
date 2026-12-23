// G8b T2: each reference-to-video row's references come from a reviewed reference note, its cells
// are unknown until a record ties its ratio to reference mode, and its operation is refused before
// it can queue: for an unquoted role, then the unqualified `image references` class, then for no
// offered cell.
import { describe, expect, test } from "bun:test";
import ledger from "../../docs/media-catalog.v1.json";
import { codecReason } from "../../src/lib/server/providers/poyo/catalog/frames/tiers";
import {
	type ReferenceNote,
	reviewedReferenceNotes,
} from "../../src/lib/server/providers/poyo/catalog/references";
import { videoQueueRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import {
	poyoWording,
	videoSamePathSentence,
} from "../../src/lib/server/services/queue/derived-video/review/poyo/terms";
import { videoVerifiedOperations } from "../../src/lib/shared/media-catalog/derived-verified";
import { videoQualifiedClasses } from "../../src/lib/shared/media-catalog/eligibility";
import {
	klingReferenceKey,
	klingReferences,
} from "../../src/lib/shared/video-studio/kling-references";
import {
	type CatalogEntry,
	deriveRow,
	deriveRows,
	type LedgerRow,
	pinned,
	staleBindings,
} from "./derive";
import { cellVerdicts, holdSentences } from "./holds";
import { reviewOnlyReason } from "./picker";
import { minimalAttempts } from "./providers/poyo/requests";
import { queueRow } from "./queue";
import { imageReferencesClass, referenceRefusal } from "./queue-build";
import { reviewManuals } from "./review-manuals";
import pageReviews from "./sources/page-reviews.json";
import catalogSource from "./sources/poyo-51e1b35.json";

const rows = deriveRows();
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};
const r2v = "reference-to-video";
const ir2v = "image-reference-to-video";
const referenceOperations: readonly string[] = [r2v, ir2v];

type Expected = [
	operation: string,
	offered: [min: number, max: number],
	documentedMax: number | null,
	order: "promised" | "caveat",
	hint: [template: string, first: number] | null,
];
const flux = "flux-3.1/reference-to-video";
const expected: Record<string, Expected> = {
	happywan: [r2v, [1, 50], 50, "promised", ["Image{n}", 1]],
	"happywan-prime": [r2v, [1, 10], 50, "promised", ["Image{n}", 1]],
	"veo3.1-fast-official": [r2v, [3, 3], 3, "caveat", null],
	"veo3.1-quality-official": [r2v, [3, 3], 3, "caveat", null],
	[flux]: [r2v, [1, 8], 8, "caveat", null],
	"runway-gen-4.5": [r2v, [1, 1], 1, "caveat", null],
	"gemini-omni-1.1-flash": [r2v, [1, 6], 6, "caveat", null],
	"gemini-omni-1.2-flash": [r2v, [1, 10], 10, "caveat", null],
	"grok-imagine-video-1.5": [r2v, [1, 7], 7, "caveat", ["<IMAGE_{n}>", 0]],
	"h3-max": [r2v, [1, 9], 9, "promised", ["Image {n}", 1]],
	"hailuo-03": [r2v, [1, 9], 9, "promised", ["Image {n}", 1]],
	"happy-horse": [r2v, [1, 9], 9, "promised", ["character{n}", 1]],
	"happy-horse-1.1": [r2v, [1, 9], 9, "caveat", null],
	"kling-4.0": [r2v, [1, 10], 10, "promised", ["@Image{n}", 1]],
	"kling-4.0-flash": [r2v, [1, 10], 10, "promised", ["@Image{n}", 1]],
	"kling-o3/4K": [r2v, [1, 4], 4, "caveat", null],
	"kling-o3/pro": [ir2v, [1, 4], 4, "caveat", null],
	"kling-o3/standard": [ir2v, [1, 4], 4, "caveat", null],
	"magi-2": [r2v, [1, 10], 10, "caveat", null],
	"muse-video-2": [r2v, [1, 10], 20, "promised", ["@Image{n}", 1]],
	"pixverse-v7": [r2v, [1, 10], 30, "promised", ["@image{n}", 1]],
	"seedance-2": [r2v, [1, 9], 9, "promised", ["@Image{n}", 1]],
	"seedance-2-fast": [r2v, [1, 9], 9, "promised", ["@Image{n}", 1]],
	"seedance-2-mini": [r2v, [1, 9], 9, "caveat", null],
	// Seedance 2.5 and Vidu Q4 document more than 10: the row offers 10, and the rest is its tail.
	"seedance-2.5": [r2v, [1, 10], 30, "caveat", ["@Image{n}", 1]],
	"seedance-2.5-flash": [r2v, [1, 10], 10, "promised", ["@Image{n}", 1]],
	"seedance-2.6": [r2v, [1, 10], 30, "promised", ["@Image{n}", 1]],
	"seedance-2.6-flash": [r2v, [1, 10], 10, "promised", ["@Image{n}", 1]],
	"vidu-q4": [r2v, [1, 10], 12, "caveat", null],
	// No source states Wan 2.7's maximum: it offers Siluet's 10, and 11 and up is question 11.
	"wan2.7-reference-to-video": [r2v, [1, 10], null, "caveat", null],
	"wan3.0-prime-reference-to-video": [r2v, [1, 10], 10, "caveat", null],
	"wan3.0-reference-to-video": [r2v, [1, 10], 10, "caveat", null],
};
/**
 * These `image_urls` reference keys have no note naming their role. `veo3.1-fast`
 * is retired and provider unsupported (it never queues); it stays because the ledger still lists
 * its reference key.
 */
const unquoted = ["omni-flash", "veo3.1-fast"];

const referenceRows = rows.filter((candidate) =>
	candidate.operations.some((operation) => referenceOperations.includes(operation)),
);
const videoNotes = reviewedReferenceNotes.filter((note) =>
	referenceOperations.includes(note.operation),
);

describe("reference rows are typed from reviewed reference notes", () => {
	test("every reference key has a typed note or an explicit missing role", () => {
		expect(referenceRows.map(({ model }) => model).sort()).toEqual(
			[...Object.keys(expected), ...unquoted].sort(),
		);
		for (const [model, [operation, [min, max], documentedMax, order, hint]] of Object.entries(
			expected,
		)) {
			const references = row(model).references;
			expect([model, row(model).operations.includes(operation)]).toEqual([model, true]);
			expect([
				model,
				references?.wire,
				references?.min,
				references?.max,
				references?.documentedMax,
				references && ("promised" in references.order ? "promised" : "caveat"),
				references?.hint ? [references.hint.template, references.hint.first] : null,
			]).toEqual([
				model,
				[
					"runway-gen-4.5",
					"flux-3.1/reference-to-video",
					"veo3.1-fast-official",
					"veo3.1-quality-official",
				].includes(model)
					? "image_urls"
					: "reference_image_urls",
				min,
				max,
				documentedMax,
				order,
				hint,
			]);
		}
		for (const model of unquoted)
			expect([model, row(model).references]).toEqual([model, undefined]);
	});

	test("Muse Image maps references sequentially while FLUX 3.1 identifies only the primary image", () => {
		expect(row("muse-image-2").references?.order).toMatchObject({ promised: true });
		for (const model of ["flux-3.1-image", "flux-3.1-image-fast"])
			expect(row(model).references).toMatchObject({ base: true, order: { caveat: true } });
	});

	test("a promised order carries the quote that promises it", () => {
		const quoteOf = (model: string) => {
			const order = row(model).references?.order;
			return order && "promised" in order ? order.quote : null;
		};
		expect(quoteOf("h3-max")).toBe(
			"Mention references in the prompt as `Image 1`, `Video 1`, and `Audio 1`, following the order in each list.",
		);
		expect(quoteOf("happy-horse")).toBe(
			"Reference the images in prompt text as `character1`, `character2`, and so on, matching the order of `reference_image_urls`.",
		);
		expect(quoteOf("seedance-2.5-flash")).toBe(
			"Reference indexes start at 1 and follow the order of the corresponding input array.",
		);
		expect(quoteOf("kling-4.0-flash")).toBe(
			"Reference images, referenced as @Image1, @Image2, and so on, in array order.",
		);
		expect(quoteOf("seedance-2-fast")).toBe(
			"You can reference images in the prompt by order, such as @Image1 or @Image2.",
		);
	});

	test("no video reference row throws for more than 16 documented references; an image row still does", () => {
		expect(row("seedance-2.5").references?.documentedMax).toBe(30);
		expect(row("vidu-q4").references?.documentedMax).toBe(12);
		const edit = (maxItems: number): CatalogEntry => ({
			model_id: "fixture-edit",
			category: "img2img",
			status: "stable",
			service_type: "generate",
			execution_mode: "async",
			billing: { type: "fixed", credits: 1 },
			input_schema: {
				type: "object",
				required: ["prompt", "image_urls"],
				properties: {
					prompt: { type: "string", maxLength: 100 },
					image_urls: { type: "array", items: { type: "string", format: "uri" }, maxItems },
				},
			},
		});
		const image: LedgerRow = {
			media: "image",
			route: "POST /api/generate/submit",
			operations: ["reference-image-edit"],
		};
		expect(deriveRow(image, "fixture-edit", edit(16), pinned).references?.max).toBe(16);
		expect(() => deriveRow(image, "fixture-edit", edit(17), pinned)).toThrow(
			"above the 16 ordinary positions Siluet allows",
		);
	});
});

describe("reference notes bind their sources and quotes", () => {
	const ledgerRow = (model: string) =>
		ledger.providers.poyo.rows.find((candidate) => candidate.ids.includes(model)) as LedgerRow;
	const entryOf = (model: string) =>
		catalogSource.entries.find(
			(candidate) => candidate.model_id === model,
		) as unknown as CatalogEntry;
	const derive = (model: string, notes: readonly ReferenceNote[]) =>
		deriveRow(ledgerRow(model), model, entryOf(model), { ...pinned, referenceNotes: notes });
	const swap = (note: ReferenceNote, next: ReferenceNote) =>
		derive(
			note.model,
			reviewedReferenceNotes.map((entry) => (entry === note ? next : entry)),
		);

	test("both schema notes must support an edit role independently of text generation", () => {
		for (const model of ["flux-3.1-image", "flux-3.1-image-fast", "muse-image-2"]) {
			for (const side of ["catalog", "rest"]) {
				const partial = derive(
					model,
					reviewedReferenceNotes.filter((note) => note.model !== model || note.source !== side),
				);
				expect(queueRow(partial, "reference-image-edit")).toBe("reference roles need review");
				expect(queueRow(partial, "text-to-image")).toBeObject();
			}
		}
	});

	function changedGuide(slug: string, section: string) {
		const pages = structuredClone(pageReviews.pages);
		const guide = pages.find(({ url }) => url === `https://poyo.ai/models/${slug}`);
		const input = guide?.sections?.find(({ from }) => from.startsWith(section));
		if (!input) throw new Error(section);
		input.sha256 = "0".repeat(64);
		return { pages };
	}

	test("a revised input limit or tag guide holds only the affected edits", () => {
		for (const [model, section] of [
			["flux-3.1-image", "03 How do text"],
			["flux-3.1-image-fast", "03 How do text"],
			["muse-image-2", "Image Urls Added"],
			["muse-image-2", "05 How do @Image1"],
		]) {
			const slug = model.startsWith("flux") ? "flux-3-1-image" : model;
			const options = changedGuide(slug, section);
			expect(queueRow(row(model), "reference-image-edit", options)).toBe(
				"reference guide needs review",
			);
			expect(queueRow(row(model), "text-to-image", options)).toBeObject();
		}
	});

	test("Muse Video 2 binds sizes and input guidance separately for each mode", () => {
		const model = "muse-video-2";
		const muse = row(model);
		const start = "first-frame-to-video";
		const sizes = changedGuide(model, "04 What duration");
		const prices = changedGuide(model, "03 How much");
		const form = changedGuide(model, "Image Urls Added");
		const opening = changedGuide(model, "02 Image to Video");
		const tags = changedGuide(model, "05 How do @Image1");
		for (const [guide, operation, queued, wording] of [
			[opening, start, ["text-to-video", r2v], "video guide"],
			[sizes, "text-to-video", [], "video sizes"],
			[tags, r2v, ["text-to-video", start], "reference guide"],
		] as const) {
			const reason = queueRow(muse, operation, guide);
			if (typeof reason !== "string") throw new Error("Unreviewed operation");
			expect(reviewOnlyReason(muse, [{ model, operation, reason }], queued)).toContain(wording);
		}
		for (const operation of [start, r2v, "text-to-video"] as const) {
			expect(queueRow(muse, operation, sizes)).toBe("video sizes need review");
			expect(queueRow(muse, operation, prices)).toBeObject();
			for (const [guide, required] of [
				[form, operation !== "text-to-video"],
				[opening, operation === start],
				[tags, operation === r2v],
			] as const) {
				const result = queueRow(muse, operation, guide);
				if (required)
					expect(result).toBe(
						operation === start ? "video guide needs review" : "reference guide needs review",
					);
				else expect(result).toBeObject();
			}
		}
	});

	const pixverseModes = ["text-to-video", "first-frame-to-video", r2v] as const;
	test.each<[string, readonly string[]]>([
		["01 3–60 Second Continuous Video", pixverseModes],
		["02 Image to Video", ["first-frame-to-video"]],
		["03 Reference to Video", [r2v]],
		["Reference Image Urls Added", [r2v]],
		["02 How much", []],
		["03 How does the PixVerse", []],
	])("a revision to PixVerse V7’s “%s” holds only the modes that rely on it", (section, held) => {
		const model = "pixverse-v7";
		const pixverse = row(model);
		const options = changedGuide(model, section);
		for (const operation of pixverseModes) {
			const result = queueRow(pixverse, operation, options);
			if (held.includes(operation)) expect(result).toBe("video guide needs review");
			else expect(result).toBeObject();
		}
	});

	const kling45Modes = [
		"text-to-video",
		"first-frame-to-video",
		"first-and-last-frame-to-video",
	] as const;
	test.each<[string, readonly string[]]>([
		["API Input Form Prompt", kling45Modes],
		["03 What durations", kling45Modes],
		["04 How do start", kling45Modes.slice(1)],
		["05 Which aspect", ["text-to-video"]],
		["02 How much", []],
		["Kling · Billed", []],
	])("a revision to Kling 4.5 Preview’s “%s” holds only the affected modes", (section, held) => {
		const kling = row("kling-4.5-preview");
		const options = changedGuide("kling-4-5-preview", section);
		for (const operation of kling45Modes) {
			const result = queueRow(kling, operation, options);
			if (held.includes(operation)) expect(result).toBe("video guide needs review");
			else expect(result).toBeObject();
		}
	});

	test("only Runway, Flux and the two Veo Official reference keys can bind image_urls as a video reference wire", () => {
		const note = videoNotes.find((candidate) => candidate.model === flux) as ReferenceNote;
		expect(swap(note, { ...note, wire: "reference_image_urls" }).references).toBeUndefined();
		for (const model of unquoted.filter((id) => row(id).catalog)) {
			const schemaSha256 = row(model).catalog as string;
			expect(derive(model, [{ ...note, model, schemaSha256 }]).references).toBeUndefined();
		}
	});

	test("Veo requires the generation_type note even when the shared array admits three", () => {
		for (const note of videoNotes.filter((note) => note.model.startsWith("veo3.1-"))) {
			expect(() => swap(note, { ...note, quoteAt: undefined })).toThrow("reference note");
			expect(() => swap(note, { ...note, documentedMax: 2 })).toThrow("three-image mode");
		}
	});
	test("one note per reference row, and each passes, fails on a changed quote and is stale on a changed hash", () => {
		expect(videoNotes.map(({ model }) => model).sort()).toEqual(Object.keys(expected).sort());
		for (const note of videoNotes) {
			expect(swap(note, note).references?.wire).toBe(note.wire);
			expect(() => swap(note, { ...note, quote: `${note.quote} (changed)` })).toThrow(
				"reference note",
			);
			const stale = { ...note, schemaSha256: "0".repeat(64) };
			// A note on another hash binds no row: the row has no references and the note is stale.
			expect(swap(note, stale).references).toBeUndefined();
			expect(staleBindings(rows, undefined, [stale], [], [], undefined, [], [], [], [])).toEqual([
				`${note.model} ${note.wire} (${note.source} note)`,
			]);
		}
		expect(staleBindings(rows)).toEqual([]);
	});

	test("a page-backed quote stands in the page's references review at its pinned digest", () => {
		const paged = videoNotes.filter((note) => note.page);
		expect(paged.map(({ model }) => model).sort()).toEqual([
			flux,
			"grok-imagine-video-1.5",
			"h3-max",
			"happy-horse",
			"happywan",
			"happywan-prime",
			"kling-4.0",
			"magi-2",
			"muse-video-2",
			"pixverse-v7",
			"runway-gen-4.5",
			"seedance-2.5",
			"seedance-2.5-flash",
			"seedance-2.6",
			"seedance-2.6-flash",
		]);
		for (const note of paged) {
			const page = note.page as NonNullable<ReferenceNote["page"]>;
			expect(() =>
				swap(note, { ...note, page: { ...page, quote: `${page.quote} (changed)` } }),
			).toThrow("pinned review lacks");
			const moved = { ...note, page: { ...page, sha256: "1".repeat(64) } };
			expect(() => swap(note, moved)).toThrow("pinned review lacks");
			expect(staleBindings(rows, undefined, [moved], [], [], undefined, [], [], [], [])).toEqual([
				`${note.model} ${note.wire} (page ${page.url})`,
			]);
		}
	});

	test("a hint's first token must stand in a bound quote", () => {
		const h3 = videoNotes.find((note) => note.model === "h3-max") as ReferenceNote;
		expect(() => swap(h3, { ...h3, hint: { template: "Image {n}", first: 0 } })).toThrow("hint");
		const grok = videoNotes.find(
			(note) => note.model === "grok-imagine-video-1.5",
		) as ReferenceNote;
		expect(() =>
			swap(grok, { ...grok, hint: { template: "<IMAGE_{n}>", first: 1 } }),
		).not.toThrow();
		expect(() => swap(grok, { ...grok, hint: { template: "<IMG_{n}>", first: 0 } })).toThrow(
			"hint",
		);
	});
});

describe("a reference key has no offered cell until a record ties its ratio to reference mode", () => {
	test("every non-codec cell is unknown, and codec cells stay codec", () => {
		// Without a record: T3 adds the records that release a key's cells (reference-rules.test.ts).
		for (const candidate of referenceRows)
			for (const operation of candidate.operations.filter((op) => referenceOperations.includes(op)))
				for (const { cell, verdict } of cellVerdicts(candidate, operation, { explicit: [] })
					.cells) {
					if (verdict.state === "codec") {
						expect(verdict.reason).toBe(codecReason);
						continue;
					}
					expect([candidate.model, cell, verdict]).toEqual([
						candidate.model,
						cell,
						{
							state: "unknown",
							question: 11,
							reason: "no documented frame bound for reference mode",
						},
					]);
				}
		// Seedance 2.5's 1080p and 4k and Seedance 2's 4k are codec cells in every mode.
		const codec = (model: string) =>
			cellVerdicts(row(model), r2v, { explicit: [] })
				.cells.filter(({ verdict }) => verdict.state === "codec")
				.map(({ cell }) => cell.resolution);
		expect(new Set(codec("seedance-2.5"))).toEqual(new Set(["1080p", "4k"]));
		expect(new Set(codec("seedance-2"))).toEqual(new Set(["4k"]));
	});
});

describe("queueRow refuses a reference operation before it can queue", () => {
	const withImageReferences = [...videoQualifiedClasses(), imageReferencesClass];

	test("H3 Max: the image references class, then no offered cell", () => {
		expect(imageReferencesClass).toBe("image references");
		// Without H3 Max's registration (T5), the class is unqualified.
		const unregistered = videoQualifiedClasses().filter((name) => name !== imageReferencesClass);
		expect(queueRow(row("h3-max"), r2v, { classes: unregistered })).toBe(
			"class not yet qualified: image references",
		);
		// Without its record (from T3 a key with no offered cell takes the frame hold first in queueRow).
		expect(referenceRefusal(row("h3-max"), r2v, withImageReferences, { explicit: [] })).toBe(
			"no offered cell",
		);
	});

	test.each(["elements", "frames beside references"])(
		"Kling requires the %s class beside image references",
		(name) => {
			const classes = videoQualifiedClasses().filter((item) => item !== name);
			expect(queueRow(row("kling-4.0"), r2v, { classes })).toBe(`class not yet qualified: ${name}`);
			expect(typeof queueRow(row("h3-max"), r2v, { classes })).toBe("object");
		},
	);

	test("Kling Review cannot borrow the verified classes on another route", () => {
		const projected = videoQueueRowFor(klingReferenceKey);
		if (!projected) throw new Error("Missing Kling reference projection");
		const other = structuredClone(projected);
		Object.assign(other.key, { route: "POST /other" });
		expect(poyoWording(other).samePath).toBe(videoSamePathSentence);
	});

	test.each([
		{ classes: ["elements"] },
		{ classes: ["frames beside references"] },
		{ key: { ...klingReferenceKey, route: "POST /other" } },
	])("Kling Queue and Review require both classes on this exact key after %j", (change) => {
		const entry = videoVerifiedOperations.find(({ key }) => klingReferences(key));
		const projected = videoQueueRowFor(klingReferenceKey);
		if (!entry || !projected) throw new Error("Missing Kling reference registration");
		const original = { ...entry };
		// Family classes alone cannot stand in for the exact representative.
		const classes = videoQualifiedClasses();
		try {
			Object.assign(entry, change);
			expect({
				queued: typeof queueRow(row("kling-4.0"), r2v, { classes }) === "object",
				wording: poyoWording(projected).samePath,
			}).toEqual({ queued: false, wording: videoSamePathSentence });
		} finally {
			Object.assign(entry, original);
		}
	});

	test("the other image_urls reference keys: reference role not quoted", () => {
		for (const model of unquoted)
			expect([model, referenceRefusal(row(model), r2v, withImageReferences)]).toEqual([
				model,
				"reference role not quoted",
			]);
	});

	test("only reference-to-video takes the refusal", () => {
		expect(referenceRefusal(row("h3-max"), "first-frame-to-video", [])).toBeNull();
		expect(referenceRefusal(row("h3-max"), "text-to-video", [])).toBeNull();
	});
});

describe("the minimal request of a reference operation", () => {
	test("sends the required inputs, the prompt and the row's reference wire", () => {
		const properties = { prompt: {}, reference_image_urls: {}, image_urls: {} };
		expect(
			minimalAttempts(r2v, ["prompt"], ["image_urls", "reference_image_urls"], properties),
		).toEqual([["prompt", "reference_image_urls"]]);
		expect(minimalAttempts(r2v, [], ["image_urls"], { prompt: {}, image_urls: {} })).toEqual([
			["prompt", "image_urls"],
		]);
	});
});

describe("reference mode's one output comes from the model page", () => {
	test("H3 Max's reference key reads its page's one MP4", () => {
		expect(row("h3-max").counts?.[r2v]).toBeNull();
		expect(row("h3-max").examples?.[r2v]).toBe("mp4");
	});

	test("Wan 3.0's pages count up to 5 input videos, which their reviews read by hand, so their reference keys read the one MP4", () => {
		const sentence = "Reference or source videos for reference-to-video, up to 5 videos.";
		for (const [model, slug] of [
			["wan3.0-reference-to-video", "wan-3-0"],
			["wan3.0-prime-reference-to-video", "wan-3-0-video-prime"],
		]) {
			expect(row(model).outputPending?.[r2v]).toBeUndefined();
			expect(row(model).counts?.[r2v]).toBeNull();
			expect(row(model).examples?.[r2v]).toBe("mp4");
			const verdict = pinned.pages?.[`https://poyo.ai/models/${slug}/llms.txt`]?.outputSchema;
			expect(verdict?.references).toEqual([]);
			expect(Object.keys(verdict?.reviewed ?? {})).toEqual([sentence]);
		}
	});

	test("Vidu Q4's held page names no file: no count, and its reference key records the example", () => {
		const vidu = row("vidu-q4");
		expect(vidu.examples?.[r2v]).toBe("none");
		expect(vidu.counts?.[r2v]).toBeUndefined();
		expect(vidu.outputPending?.[r2v]).toBeDefined();
		// C1 records the no-file example separately for the first-frame operation.
		expect(vidu.examples?.["first-frame-to-video"]).toBe("none");
		expect(holdSentences.output("none")).toBe(
			"Poyo.ai's example output for this model names no file",
		);
	});
});

test("Runway withdraws reference mode on changed role, schemas or pages without a text manual pin", () => {
	const model = "runway-gen-4.5";
	const runway = row(model);
	const { references } = runway;
	if (!references) throw new Error(model);
	for (const patch of [
		{ catalog: null },
		{ rest: null },
		{ rest: "0".repeat(64) },
		{ references: undefined },
		{ references: { ...references, max: 2 } },
		{ references: { ...references, wire: "reference_image_urls" as const } },
	])
		expect(queueRow({ ...runway, ...patch }, r2v)).toBe("Runway reference evidence changed");
	for (const suffix of ["/runway-gen-4-5.md", "/runway-gen-4-5/llms.txt"]) {
		const pages = pageReviews.pages.map((page) =>
			page.url.endsWith(suffix) ? { ...page, sha256: "0".repeat(64) } : page,
		);
		expect(queueRow(runway, r2v, { pages })).toBe("Runway reference evidence changed");
	}
	expect(queueRow(runway, "text-to-video", { pages: [] })).toBeObject();
	expect(reviewManuals([model], pageReviews.pages)).toEqual({});
});
