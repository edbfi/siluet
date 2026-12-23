import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
	klingElementEvidence,
	klingSeriesInference,
} from "../../src/lib/server/providers/poyo/catalog/image/kling";
import { klingNamedEvidence } from "../../src/lib/server/providers/poyo/catalog/image/kling-named";
import { translator } from "../../src/lib/server/providers/poyo/catalog/image/translator";
import { ideogramMaskEvidence } from "../../src/lib/server/providers/poyo/catalog/references";
import { reviewedRules } from "../../src/lib/server/providers/poyo/catalog/rules";
import {
	isKlingImageEdit,
	isKlingNamed,
	isKlingSet,
} from "../../src/lib/shared/gallery/kling-image-set";
import { slotPlaceholder } from "../../src/lib/shared/image-studio/file-edit";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { qualifiedClasses } from "../../src/lib/shared/media-catalog/eligibility";
import { imageCountFor, imagesField } from "../../src/lib/shared/media-catalog/image-counts";
import {
	expandQueueRows,
	type TabulatedQueue,
} from "../../src/lib/shared/media-catalog/queue-fields-projection";
import type { ImageQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import { type Schema, validateBody } from "../../src/lib/shared/media-catalog/schema";
import {
	formDims,
	type PriceForm,
	priceFormFor,
	priceForms,
	rateKeyFor,
} from "../pricing/providers/poyo/forms";
import { type DerivedRow, deriveRows, refuseScopedIds } from "./derive";
import { pickerRows } from "./picker";
import { sha256 } from "./project";
import {
	imageContractsPath,
	queuePath,
	queueProjection,
	queueRow,
	queueSchemasPath,
	renderImageContracts,
	renderQueue,
	renderQueueSchemas,
	shippedImageRowsOf,
} from "./queue";
import { priceBinding, rowSchemas } from "./queue-build";
import pageReviews from "./sources/page-reviews.json";
import catalog from "./sources/poyo-51e1b35.json";
import openapi from "./sources/poyo-openapi-2026-12-22.json";
import record from "./sources/sources.json";

const rows = deriveRows();
// The image projection; text-to-video and frame rows have their own tests (video-queue.test.ts,
// frame-slots.test.ts).
const projected = queueProjection(rows);
const videoOperations = [
	"text-to-video",
	"first-frame-to-video",
	"first-and-last-frame-to-video",
	"reference-to-video",
];
const image = ({ operation }: { operation: string }) => !videoOperations.includes(operation);
const projection = {
	...projected,
	rows: projected.rows.filter(({ key }) => image(key)),
	pending: projected.pending.filter(image),
};
/** A queue row by its full key, never by projection order. */
const row = (model: string, operation = "text-to-image") =>
	projection.rows.find(
		(entry) =>
			entry.key.provider === "poyo" &&
			entry.key.model === model &&
			entry.key.route === "POST /api/generate/submit" &&
			entry.key.operation === operation,
	);
const pending = (model: string, operation = "text-to-image") =>
	projection.pending.find((entry) => entry.model === model && entry.operation === operation);
const edit = "reference-image-edit";
const text = projection.rows.filter(({ key }) => key.operation === "text-to-image");
const edits = projection.rows.filter(({ key }) => key.operation === edit);

test("both queue projections reproduce byte for byte, canonical and small", () => {
	for (const [path, render] of [
		[queuePath, renderQueue],
		[queueSchemasPath, renderQueueSchemas],
		[imageContractsPath, renderImageContracts],
	] as const) {
		const committed = readFileSync(path, "utf8");
		expect(render()).toBe(committed);
		expect(`${canonicalJson(JSON.parse(committed))}\n`).toBe(committed);
		expect(Buffer.byteLength(committed)).toBeLessThan(500 * 1024);
	}
	// G6's 25 closed-absent keys measured 48,303 bytes, so the cap rose to the next KiB above it;
	// bria-rmbg-3.0's row brought it to 48,891 bytes, under it. T8's released custom ranges
	// measured 51,182 bytes, so it rose to the next KiB above them. G7b's price bindings on the two
	// image table rows measured 51,253 bytes, so it rose to the next KiB again. G6b's guides on the
	// two Ideogram edits brought it to 51,468 bytes, under it. G7c's scoped rate keys, its 16 price
	// bindings and 8 billed tiers measured 54,190 bytes, so it rose to the next KiB above them.
	// G13b's 8K on kling-4.0-image's two rows brought it to 54,200 bytes, under it. G16 T0 moved
	// the contract digests to the server's image-contracts.json: 49,364 bytes. G16 T3's verified map
	// on kling-4.0-image's two rows brought it to 49,431 bytes, and G15's five follow values to
	// 49,516 bytes. Leaving out the unread `formats`, `gallery` and `expected` brought it to 47,255.
	// Stating each repeated value once (projection-tables.ts) brought it to 25,729 bytes, and the
	// cap fell to 28 KiB. Writing each row as an array of its columns brought it to 20,197 bytes,
	// and the cap fell to 22 KiB.
	expect(Buffer.byteLength(readFileSync(queuePath))).toBeLessThan(22 * 1024);
});

test("the shipped rows leave out the schema digests, the order quote, the contract digest and the unread output fields", () => {
	const file = JSON.parse(readFileSync(queuePath, "utf8")) as TabulatedQueue;
	expect(file.fieldTable?.columns).toEqual(expect.arrayContaining(["wire", "kind"]));
	// The rows share their repeated values (projection-tables.ts): Poyo.ai's provider and route
	// once, each repeated property or key field once in its table, and each row as an array of
	// its columns.
	expect(file.shared).toEqual({
		key: { provider: "poyo", route: "POST /api/generate/submit" },
	});
	expect(Object.keys(file.tables ?? {}).sort()).toEqual([
		"basis",
		"combinations",
		"count",
		"d4",
		"key.operation",
		"price",
		"prompt",
		"references",
	]);
	expect(file.columns).toContain("key.model");
	for (const entry of expandQueueRows<ImageQueueRow>({ ...file, shared: {} }))
		expect(Object.keys(entry.key)).toEqual(["model", "operation"]);
	const shipped = expandQueueRows<Record<string, unknown>>(file);
	expect(shipped).toStrictEqual(shippedImageRowsOf(projected));
	expect(JSON.stringify(shipped)).toBe(canonicalJson(shippedImageRowsOf(projected)));
	expect(shipped).toHaveLength(projection.rows.length);
	for (const [index, built] of projection.rows.entries()) {
		// The browser reads neither `formats` nor `gallery`: Review takes the format from the sent
		// field and the Gallery statement from the stated pixels. It reads `expected`, the type a row
		// without a format option documents.
		const {
			schemas,
			references,
			contract: _contract,
			formats: _formats,
			gallery: _gallery,
			...rest
		} = built;
		const order =
			references && ("promised" in references.order ? { promised: true } : references.order);
		// Kling 4.0's tier field also carries its verified cells (G16), and five edit size fields
		// their follow value (G15), outside the digest.
		const follows: Record<string, string> = {
			"ideogram-v4.5-edit": "auto",
			"ideogram-v4.6-edit": "auto",
			"minimax-h3-image": "auto",
			"mai-image-2.7": "omit",
			"mai-image-2.7-flash": "omit",
		};
		const fields = rest.fields.map((item) =>
			built.key.model === "kling-4.0-image" && item.wire === "resolution"
				? { ...item, verified: { "8K": { size: ["1:1"] } } }
				: built.key.operation === "reference-image-edit" &&
						item.wire === "size" &&
						Object.hasOwn(follows, built.key.model)
					? { ...item, follows: follows[built.key.model] }
					: item,
		);
		expect(shipped[index]).toEqual({
			...rest,
			fields,
			...(references && { references: { ...references, order } }),
		});
		expect(schemas.catalog).toMatch(/^[0-9a-f]{64}$/);
	}
	// Recraft's three raster models return WebP, so Review expects it without an output format.
	for (const model of ["recraft-v4.1", "recraft-v4.1-flash", "recraft-v4.1-pro"])
		expect(shipped.find((entry) => (entry.key as { model: string }).model === model)).toMatchObject(
			{ expected: "webp" },
		);
	// The contract still changes with the order quote and the schema digests.
	const klein = row("flux-3-klein-edit", edit);
	expect(klein?.references?.order).toEqual({
		promised: true,
		quote: "Reference images in prompt order",
	});
	const { contract, ...rest } = klein as NonNullable<typeof klein>;
	const requoted = {
		...rest,
		references: { ...rest.references, order: { promised: true, quote: "x" } },
	};
	expect(sha256(canonicalJson(requoted))).not.toBe(contract);
	const repinned = { ...rest, schemas: { ...rest.schemas, rest: null } };
	expect(sha256(canonicalJson(repinned))).not.toBe(contract);
});

const closedAbsentText = [
	"gpt-image-2.5-fixed",
	"gpt-image-2.5-flare",
	"gpt-image-2.5-sunburst",
	"gpt-image-2.6-fixed",
	"gpt-image-2.6-flare",
	"gpt-image-2.6-sunburst",
	"ideogram-v4.5",
	"ideogram-v4.6",
	"kling-4.0-image",
	"mai-image-2.6",
	"mai-image-2.6-flash",
	"mai-image-2.7",
	"mai-image-2.7-flash",
	"minimax-h3-image",
	"muse-image-2",
	"nano-banana-3",
	"recraft-v4.1",
	"recraft-v4.1-flash",
	"recraft-v4.1-pro",
];
const closedAbsentEdits = [
	"ideogram-v4.5-edit",
	"ideogram-v4.6-edit",
	"kling-4.0-image",
	"mai-image-2.6",
	"mai-image-2.6-flash",
	"mai-image-2.7",
	"mai-image-2.7-flash",
	"minimax-h3-image",
	"muse-image-2",
	"nano-banana-3",
];

test("the text-to-image queue matches the reviewed models and filtering states", () => {
	expect(text.map(({ key }) => key.model)).toEqual(
		[
			"flux-3-klein",
			"flux-3.1-image",
			"flux-3.1-image-fast",
			"flux-dev",
			"flux-schnell",
			"gpt-4o-image",
			"gpt-image-1.5",
			"gpt-image-2",
			"grok-imagine-image-2.0",
			"grok-imagine-image-quality",
			"kling-o3-image",
			"nano-banana-2",
			"nano-banana-pro",
			"qwen-image-2.1",
			"seedream-4",
			"seedream-4.5",
			"seedream-5.0-flash",
			"seedream-5.0-lite",
			"seedream-5.0-pro",
			"wan-2.7-image",
			"wan-2.7-image-pro",
			...closedAbsentText,
		].sort(),
	);
	const states = text.map(({ d4 }) => d4.d4);
	expect(states.filter((state) => state === "declared")).toHaveLength(8);
	expect(states.filter((state) => state === "open-absent")).toHaveLength(13);
	expect(text.filter(({ d4 }) => d4.d4 === "closed-absent").map(({ key }) => key.model)).toEqual(
		closedAbsentText,
	);
	for (const { key } of projection.rows)
		expect(key).toEqual({
			provider: "poyo",
			model: key.model,
			route: "POST /api/generate/submit",
			operation: key.operation,
		});
	expect([...new Set(projection.rows.map(({ key }) => key.operation))]).toEqual([
		"image-background-removal",
		"text-to-image",
		edit,
		"localized-mask-image-edit",
		"sequential-image-set",
		"image-translation",
	]);
});

test("the edit queue matches the reviewed models, filtering states and reference limits", () => {
	expect(edits.map(({ key }) => key.model)).toEqual(
		[
			"flux-3-klein-edit",
			"flux-3.1-image",
			"flux-3.1-image-fast",
			"flux-dev",
			"gpt-4o-image",
			"gpt-4o-image-edit",
			"gpt-image-1.5",
			"gpt-image-1.5-edit",
			"gpt-image-2-edit",
			"grok-imagine-image-2.0",
			"grok-imagine-image-quality",
			"kling-o1-image-edit",
			"kling-o3-image-edit",
			"nano-banana-2-edit",
			"nano-banana-pro-edit",
			"seedream-4-edit",
			"seedream-4.5-edit",
			"seedream-5.0-lite-edit",
			"seedream-5.0-pro-edit",
			"wan-2.7-image",
			"wan-2.7-image-pro",
			...closedAbsentEdits,
		].sort(),
	);
	const states = edits.map(({ d4 }) => d4.d4);
	expect(states.filter((state) => state === "declared")).toHaveLength(6);
	expect(states.filter((state) => state === "open-absent")).toHaveLength(15);
	expect(edits.filter(({ d4 }) => d4.d4 === "closed-absent").map(({ key }) => key.model)).toEqual(
		closedAbsentEdits,
	);
	// Nano Banana 2.1's page is silent on both modes, and the six gpt edits wait on question 9.
	for (const operation of ["text-to-image", edit])
		expect(pending("nano-banana-2.1", operation)?.reason).toBe(
			"no evidence of one output (page reviewed, silent)",
		);
	for (const version of [
		"2.5-fixed",
		"2.5-flare",
		"2.5-sunburst",
		"2.6-fixed",
		"2.6-flare",
		"2.6-sunburst",
	])
		expect(pending(`gpt-image-${version}`, edit)?.reason).toBe(
			"no evidence of one output: question 9",
		);
	for (const entry of edits) {
		expect(entry.rateKey).toBe(`${entry.key.model}:${edit}`);
		expect(entry.references).toBeDefined();
	}
	expect(row("wan-2.7-image", edit)?.references).toEqual({
		wire: "image_urls",
		min: 1,
		max: 4,
		documentedMax: 4,
		order: { promised: true, quote: "Order matters" },
	});
	// Its documented 14 is offered whole (G6b).
	expect(row("nano-banana-pro-edit", edit)?.references).toMatchObject({
		max: 14,
		documentedMax: 14,
	});
	expect(row("gpt-image-2-edit", edit)?.count).toBeNull();
	expect(row("seedream-4-edit", edit)?.count).toBe(1);
	// The conditional page rows, the question-9 edits and the closed-absent edits stay pending.
	expect(pending("flux-2-pro-edit", edit)?.reason).toBe(
		"no evidence of one output (page reviewed, silent)",
	);
	expect(pending("seedream-5.0-flash-edit", edit)?.reason).toBe(
		"no evidence of one output: question 9",
	);
	expect(pending("qwen-image-2.1", edit)?.reason).toBe("no evidence of one output: question 9");
});

test("each image row's contract digest stays on the server, in image-contracts.json", () => {
	expect(imageContractsPath.pathname).toEndWith(
		"/src/lib/server/providers/poyo/image-contracts.json",
	);
	const digests = JSON.parse(readFileSync(imageContractsPath, "utf8")) as Record<string, string>;
	expect(Object.keys(digests).sort()).toEqual(
		projection.rows.map(({ key }) => `${key.model} ${key.operation}`).sort(),
	);
	for (const built of projection.rows)
		expect(digests[`${built.key.model} ${built.key.operation}`]).toBe(built.contract);
	expect(projection.rows).toHaveLength(75);
});

test("flux-dev projects both keys with their own contract digests", () => {
	const both = projection.rows.filter(({ key }) => key.model === "flux-dev");
	expect(both.map(({ key }) => key.operation)).toEqual(["text-to-image", edit]);
	expect(both[0].contract).not.toBe(both[1].contract);
	expect(both[0].references).toBeUndefined();
	expect(both[1].references).toMatchObject({ min: 1, max: 1 });
});

test("bria-rmbg-3.0 queues its background removal: an optional prompt, a PNG and the Gallery bound", () => {
	const bria = rows.find((candidate) => candidate.model === "bria-rmbg-3.0") as DerivedRow;
	const made = queueRow(bria, "image-background-removal");
	if (typeof made === "string") throw new Error(made);
	expect(made).toMatchObject({
		key: { model: "bria-rmbg-3.0", operation: "image-background-removal" },
		prompt: { min: 1, max: 2000, documented: true, optional: true },
		count: null,
		fields: [],
		expected: "png",
		formats: null,
		gallery: true,
		rateKey: "bria-rmbg-3.0:image-background-removal",
		references: { min: 1, max: 1, documentedMax: 1 },
		d4: { d4: "closed-absent" },
	});
	expect(row("bria-rmbg-3.0", "image-background-removal")).toEqual(made);
	expect(projection.pending.some(({ model }) => model === "bria-rmbg-3.0")).toBe(false);
	// The empty prompt is omitted from the request; the contract carries png and the Gallery bound.
	expect(made.d4).toEqual({ d4: "closed-absent", closedBy: "both" });
});

test("an unqualified class keeps the row pending with its class", () => {
	const flux = rows.find((row) => row.model === "flux-dev") as DerivedRow;
	const numbered: DerivedRow = {
		...flux,
		options: [
			...flux.options,
			{
				field: "guidance",
				kind: "number",
				domain: { minimum: 0, maximum: 10 },
				default: { state: "resolved", value: 3 },
			},
		],
	};
	expect(queueRow(numbered)).toBe("class not yet qualified: number");
	expect(pending("nano-banana-pro")).toBeUndefined();
	// Verified representatives keep their shipped paths; rows pending in derivation stay so.
	expect(row("seedream-5.5")).toBeUndefined();
	expect(row("z-image")).toBeUndefined();
	expect(row("flux-2-pro")).toBeUndefined();
});

test("Seedream 4.5 and 5.0 Lite listed sizes qualify as an enum, 4.5's 4K included", () => {
	expect(row("seedream-4.5")?.fields.find((field) => field.wire === "size")).toEqual({
		wire: "size",
		kind: "enum",
		values: ["2K", "4K", "1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"],
		// The largest tier the field offers (G16).
		preselect: "4K",
	});
	expect(row("seedream-5.0-lite")?.fields.find((field) => field.wire === "size")?.values).toContain(
		"3K",
	);
});

test("gpt-image-2 queues with its eleven typed presets, refusing auto with a higher resolution", () => {
	const gpt = row("gpt-image-2");
	expect(gpt?.fields.find((field) => field.wire === "size")).toEqual({
		wire: "size",
		kind: "enum",
		values: ["auto", "1:1", "2:3", "3:2", "4:3", "3:4", "4:5", "5:4", "16:9", "9:16", "21:9"],
		// auto refuses G16's 4K default, which 16:9 offers first in schema order.
		preselect: "16:9",
		// G6 qualifies the custom-size class: the pinned page's custom range is offered.
		custom: {
			multipleOf: 16,
			maxSide: 3840,
			maxAspect: 3,
			minPixels: 655_360,
			maxPixels: 8_294_400,
		},
	});
	// G13 offers 4K where it applies, with Gallery's statement.
	expect(gpt?.fields.find((field) => field.wire === "resolution")?.values).toEqual([
		"1K",
		"2K",
		"4K",
	]);
	expect(gpt?.combinations).toEqual([
		{ when: { size: "auto" }, refuses: { resolution: ["2K", "4K"] } },
		// G6: a custom size refuses 1K, and 4K unless its long edge is 3840 (R3.2).
		{ when: { size: { custom: true } }, refuses: { resolution: ["1K"] } },
		{ when: { size: { custom: true, longEdgeNot: 3840 } }, refuses: { resolution: ["4K"] } },
		// "4K applies to 16:9, 9:16, 21:9", so every other preset refuses it.
		...["1:1", "2:3", "3:2", "4:3", "3:4", "4:5", "5:4"].map((size) => ({
			when: { size },
			refuses: { resolution: ["4K"] },
		})),
	]);
	expect(gpt?.count).toBeNull();
});

test("flux-3-klein queues with its ratios while its custom size stays unqualified", () => {
	const klein = row("flux-3-klein");
	expect(klein?.fields.find((field) => field.wire === "size")?.values).toEqual([
		"1:1",
		"4:3",
		"3:4",
		"16:9",
		"9:16",
		"3:2",
		"2:3",
	]);
	expect(klein?.fields.find((field) => field.wire === "resolution")?.values).toEqual([
		"1K",
		"2K",
		"4K",
	]);
	expect(klein?.count).toBe(1);
});

test("the pinned n: 1 and the D4 field are fixed, never options: flux-dev queues without booleans or integers", () => {
	const flux = row("flux-dev");
	expect(flux?.fields.map((field) => field.wire)).toEqual(["output_format", "size"]);
	expect(flux).toMatchObject({ count: 1, d4: { d4: "open-absent" } });
	for (const entry of projection.rows) {
		// Only an Images admission offers `n` (multi-output image sets spec, S1).
		expect(entry.fields.some((field) => field.wire === "n")).toBe(!!imageCountFor(entry.key));
		expect(entry.fields.some((field) => field.wire === "enable_safety_checker")).toBe(false);
	}
	expect(row("seedream-5.0-flash")?.count).toBeNull();
});

test("each Images row offers its documented minimum to its maximum, and both ends validate against both schemas", () => {
	const admitted = projection.rows.filter((entry) => imageCountFor(entry.key));
	// S1b: Ideogram 4.6. S2: Flux 3 Klein, Grok Imagine 2.0 and Ideogram 4.5, text and edit.
	// S4: GPT-4o Image and GPT Image 1.5, text and both edits. S3: Kling 4.0, text and edit.
	// S5: Seedream 4, 4.5 and 5.0 Lite, text and edit. S6: Kling O1 Image Edit and Kling O3 Image,
	// text and edit. S7: Wan 2.7 Image and Pro, text and edit. S9: the Kling series, 2–10.
	expect(
		Object.fromEntries(
			admitted.map((entry) => [
				`${entry.key.model} ${entry.key.operation}`,
				imagesField(entry)?.max,
			]),
		),
	).toEqual({
		"flux-3-klein text-to-image": 4,
		"flux-3-klein-edit reference-image-edit": 4,
		"grok-imagine-image-2.0 text-to-image": 4,
		"grok-imagine-image-2.0 reference-image-edit": 4,
		"ideogram-v4.5 text-to-image": 8,
		"ideogram-v4.5-edit reference-image-edit": 8,
		"gpt-4o-image text-to-image": 4,
		"gpt-4o-image reference-image-edit": 4,
		"gpt-4o-image-edit reference-image-edit": 4,
		"gpt-image-1.5 text-to-image": 4,
		"gpt-image-1.5 reference-image-edit": 4,
		"gpt-image-1.5-edit reference-image-edit": 4,
		"seedream-4 text-to-image": 15,
		"seedream-4-edit reference-image-edit": 15,
		"seedream-4.5 text-to-image": 6,
		"seedream-4.5-edit reference-image-edit": 6,
		"seedream-5.0-lite text-to-image": 15,
		"seedream-5.0-lite-edit reference-image-edit": 15,
		"ideogram-v4.6 text-to-image": 8,
		"ideogram-v4.6-edit reference-image-edit": 8,
		"ideogram-v4.6-edit localized-mask-image-edit": 8,
		"kling-4.0-image text-to-image": 9,
		"kling-4.0-image reference-image-edit": 9,
		"kling-4.0-image sequential-image-set": 10,
		"kling-o1-image-edit reference-image-edit": 9,
		"kling-o3-image text-to-image": 9,
		"kling-o3-image-edit reference-image-edit": 9,
		"wan-2.7-image text-to-image": 4,
		"wan-2.7-image reference-image-edit": 4,
		"wan-2.7-image-pro text-to-image": 4,
		"wan-2.7-image-pro reference-image-edit": 4,
	});
	for (const entry of admitted) {
		// Every admission starts on 1, except the series' 2 (S9).
		const min = imageCountFor(entry.key)?.min ?? 1;
		expect(imagesField(entry)).toEqual({
			wire: "n",
			kind: "integer",
			min,
			max: imageCountFor(entry.key)?.max,
			preselect: min,
		});
		// The count is what an empty draft sends; the field overrides it.
		expect(entry.count).toBe(min);
	}
	// A count beyond the documented maximum fails derivation with its reason.
	const ideogram = rows.find((entry) => entry.model === "ideogram-v4.6") as DerivedRow;
	const wider = {
		...ideogram,
		options: ideogram.options.map((option) =>
			option.field === "n" ? { ...option, domain: { minimum: 1, maximum: 9 } } : option,
		),
	};
	expect(queueRow(wider)).toBe("the n domain 1–9 differs from the Images admission 1–8");
	const klein = rows.find((entry) => entry.model === "flux-3-klein") as DerivedRow;
	const narrower = {
		...klein,
		options: klein.options.map((option) =>
			option.field === "n" ? { ...option, domain: { minimum: 1, maximum: 3 } } : option,
		),
	};
	expect(queueRow(narrower)).toBe("the n domain 1–3 differs from the Images admission 1–4");
	// A listed domain counts only when it lists exactly 1 through the admission's maximum.
	const gpt = rows.find((entry) => entry.model === "gpt-4o-image") as DerivedRow;
	const listed = (values: number[]) => ({
		...gpt,
		options: gpt.options.map((option) =>
			option.field === "n" ? { ...option, domain: { values } } : option,
		),
	});
	expect(queueRow(listed([1, 2, 4]))).toBe(
		"the n domain 1, 2, 4 differs from the Images admission 1–4",
	);
	expect(queueRow(listed([1, 2, 3]))).toBe(
		"the n domain 1, 2, 3 differs from the Images admission 1–4",
	);
	expect(queueRow(listed([2, 3, 4, 5]))).toBe(
		"the n domain 2, 3, 4, 5 differs from the Images admission 1–4",
	);
	expect(queueRow(listed([4, 3, 2, 1]))).not.toBeTypeOf("string");
	// Kling 4.0's series offers 2–10 (S9): the reviewed rule raises the schema's minimum of 1, and a
	// wider maximum fails derivation as on any other row.
	const kling = rows.find((entry) => entry.model === "kling-4.0-image") as DerivedRow;
	const sequence = queueRow(kling, "sequential-image-set");
	expect(typeof sequence === "string" ? sequence : imagesField(sequence)).toMatchObject({
		min: 2,
		max: 10,
		preselect: 2,
	});
	const longer = {
		...kling,
		options: kling.options.map((option) =>
			option.field === "n" ? { ...option, domain: { minimum: 1, maximum: 11 } } : option,
		),
	};
	expect(queueRow(longer, "sequential-image-set")).toBe(
		"the n domain 1–11 differs from the Images admission 2–10",
	);
});

test("Kling Image 4.0 edits bind the series' file limits to both schemas and still require an image", () => {
	const model = "kling-4.0-image";
	const file = { maxBytes: 30_000_000, minSide: 300, maxAspect: 2.5 };
	expect(row(model, edit)?.references).toMatchObject({ min: 1, max: 10, file });
	expect(row(model, "sequential-image-set")?.references).toMatchObject({ min: 0, max: 10, file });
	expect(row(model)?.references).toBeUndefined();
	const kling = rows.find((entry) => entry.model === model) as DerivedRow;
	for (const source of ["catalog", "rest"])
		expect(queueRow({ ...kling, [source]: "0".repeat(64) }, edit)).toBe(
			"Kling image edit evidence changed",
		);
	const [held] = pickerRows([{ ...kling, catalog: "0".repeat(64) }]);
	// Text holds as well: its limit to a single image was reviewed on the same schema.
	expect(held.queue).toBeUndefined();
	expect(held.reason).toBe(
		"Siluet needs to review this model's limits against Poyo.ai's updated schema",
	);
});

test("an unrelated catalog re-pin preserves the Kling edit, its contract and picker entry", () => {
	const kling = rows.find((entry) => entry.model === "kling-4.0-image") as DerivedRow;
	const before = pickerRows([kling]);
	const current = queueRow(kling, edit);
	if (typeof current === "string") throw new Error(current);
	const original = record.catalog.upstreamSha256;
	try {
		record.catalog.upstreamSha256 = "0".repeat(64);
		expect(queueRow(kling, edit)).toEqual(current);
		expect(pickerRows([kling])).toEqual(before);
	} finally {
		record.catalog.upstreamSha256 = original;
	}
});

test.each([edit, "sequential-image-set"] as const)(
	"Kling %s keeps ordinary references when element billing or source evidence changes",
	(operation) => {
		const kling = rows.find((entry) => entry.model === "kling-4.0-image") as DerivedRow;
		const current = row(kling.model, operation);
		expect(current?.references?.elements).toBeTrue();
		expect(klingElementEvidence.slots).toBe(31);
		const check = (changed: DerivedRow) => {
			const next = queueRow(changed, operation);
			if (typeof next === "string") throw new Error(next);
			expect(next.references).toMatchObject({ min: operation === edit ? 1 : 0, max: 10 });
			expect(next.references?.elements).toBeUndefined();
			expect(next.contract).not.toBe(current?.contract);
			expect(pickerRows([changed])[0].queue).toContain(operation);
		};
		// Opening a schema changes its digest and invalidates the ordinary operation too.
		for (const source of ["catalog", "rest"] as const) {
			const closedBy = source === "catalog" ? "api" : "catalog";
			const changed = {
				...kling,
				[source]: "changed",
				d4: { d4: "closed-absent", closedBy },
			} as const;
			expect(typeof queueRow(changed, operation)).toBe("string");
		}
		check({ ...kling, basis: "changed" });
		check({ ...kling, spec: "/unreviewed.json" });
		const api = openapi.manifest.find((entry) => entry.path === kling.spec);
		const manual = pageReviews.pages.find((page) => page.url.endsWith("/kling-4-0-image.md"));
		for (const source of [api, manual]) {
			if (!source?.sha256) throw new Error("Missing Kling evidence.");
			const original = source.sha256;
			try {
				source.sha256 = "0".repeat(64);
				check(kling);
			} finally {
				source.sha256 = original;
			}
		}
	},
);

test.each(["kling-o1-image-edit", "kling-o3-image-edit", "kling-o3-image"] as const)(
	"%s withdraws elements alone when any element source changes",
	(model) => {
		const entry = rows.find((row) => row.model === model) as DerivedRow;
		const operation = model === "kling-o3-image" ? "text-to-image" : edit;
		const current = row(model, operation);
		expect(current?.references?.elements).toBe("named");
		const withdrawn = (changed: DerivedRow = entry) => {
			const next = queueRow(changed, operation);
			if (typeof next === "string") throw new Error(next);
			if (operation === edit)
				expect(next.references).toEqual({ ...entry.references, max: 10 } as typeof next.references);
			else expect(next).not.toHaveProperty("references");
			return next;
		};
		const pins = klingNamedEvidence[model];
		const sources = [
			openapi.manifest.find(({ path }) => path === pins.spec),
			...Object.keys(pins.pages).map((url) => pageReviews.pages.find((page) => page.url === url)),
		];
		expect(sources).toHaveLength(
			{ "kling-o1-image-edit": 5, "kling-o3-image-edit": 3, "kling-o3-image": 4 }[model],
		);
		for (const source of sources) {
			if (!source?.sha256) throw new Error("Missing Kling evidence.");
			const original = source.sha256;
			try {
				source.sha256 = "0".repeat(64);
				// The plain edit keeps its digest, so its unused Reviews and claims stand.
				expect(withdrawn().contract).toBe(current?.contract as string);
			} finally {
				source.sha256 = original;
			}
		}
		withdrawn({ ...entry, basis: "changed" });
		withdrawn({ ...entry, inputs: ["image_urls"] });
	},
);

test("series elements depend on the qualified edit and the manual’s mode and order statements", () => {
	const kling = rows.find((entry) => entry.model === "kling-4.0-image") as DerivedRow;
	const series = "sequential-image-set";
	const plain = (candidate: DerivedRow) => {
		const next = queueRow(candidate, series);
		if (typeof next === "string") throw new Error(next);
		expect(next.references?.elements).toBeUndefined();
		expect(next.contract).not.toBe(row(kling.model, series)?.contract);
		expect(next.fixed).toEqual({ enable_sequential: true });
	};
	plain({ ...kling, operations: kling.operations.filter((operation) => operation !== edit) });
	plain({ ...kling, operationPending: { [edit]: ["review required"] } });
	const constraints = pageReviews.pages.find((page) => page.url === klingElementEvidence.manualUrl)
		?.constraints?.["kling-4.0-image"];
	if (!constraints) throw new Error("Missing Kling manual");
	const original = constraints.kling_elements;
	const before = queueRow(kling, edit);
	try {
		for (const quote of klingSeriesInference.quotes) {
			constraints.kling_elements = original.replace(quote, "");
			plain(kling);
			expect(queueRow(kling, edit)).toEqual(before);
		}
	} finally {
		constraints.kling_elements = original;
	}
});

test("each row carries its prompt limits, formats, combinations, rate key and contract digest", () => {
	expect(row("gpt-4o-image")?.prompt).toEqual({ min: 1, max: 1000, documented: true });
	// Undocumented limits take Siluet's 5,000-code-point image envelope.
	expect(row("flux-dev")?.prompt).toEqual({ min: 1, max: 5000, documented: false });
	expect(row("flux-dev")?.fields.find((field) => field.wire === "output_format")).toEqual({
		wire: "output_format",
		kind: "enum",
		values: ["jpeg", "png"],
		preselect: "png",
	});
	expect(row("gpt-4o-image")?.formats).toBeNull();
	expect(row("kling-o3-image")?.formats).toEqual(["jpeg", "png", "webp"]);
	for (const entry of projection.rows) {
		// Text keeps the bare model key; every other operation is scoped, `<model>:<operation>`.
		expect(entry.rateKey).toBe(
			entry.key.operation === "text-to-image"
				? entry.key.model
				: `${entry.key.model}:${entry.key.operation}`,
		);
		expect(entry.gallery).toBe(true);
		const { contract, ...rest } = entry;
		// O1 and O3 leave the element offer out of a plain request's digest.
		if (isKlingNamed(entry.key) && rest.references) {
			const { elements: _elements, ...references } = rest.references;
			if (references.max) rest.references = references;
			else delete rest.references;
		}
		expect(contract).toBe(
			sha256(
				canonicalJson(
					entry.key.operation === translator.operation
						? { contract: rest, translator }
						: isKlingImageEdit(entry.key)
							? { contract: rest, klingElementEvidence }
							: isKlingSet(entry.key)
								? {
										contract: rest,
										klingElementEvidence,
										klingSeriesInference,
										seriesEdit: row(entry.key.model, edit)?.contract,
									}
								: entry.key.operation === "localized-mask-image-edit"
									? { contract: rest, evidence: ideogramMaskEvidence }
									: rest,
				),
			),
		);
	}
	expect(projection.revision).toMatch(/^[0-9a-f]{40}$/);
	// Review dates the schema from the sources record, never from a literal.
	expect(projection.revision).toBe(record.catalog.revision);
	expect(projection.publishedAt).toBe(record.catalog.publishedAt);
});

test("the projection carries qwen-image-2.1's combination rule once it queues", () => {
	const qwen = rows.find((candidate) => candidate.model === "qwen-image-2.1") as DerivedRow;
	expect(qwen.combinations).toEqual([
		{ when: { background: "transparent" }, refuses: { output_format: ["jpeg"] } },
	]);
	// Every combination a queue row carries names two of its own fields.
	for (const entry of projection.rows)
		for (const rule of entry.combinations) {
			const names = [...Object.keys(rule.when), ...Object.keys(rule.refuses)];
			for (const name of names)
				expect(entry.fields.some((field) => field.wire === name)).toBe(true);
		}
});

test("each row's preselected body validates against both of its pinned schemas", () => {
	const schemas = JSON.parse(readFileSync(queueSchemasPath, "utf8")) as {
		rows: Record<string, { catalog: string; rest: string | null }>;
		schemas: Record<string, Schema>;
	};
	for (const entry of projection.rows) {
		const bound = schemas.rows[`${entry.key.model} ${entry.key.operation}`];
		expect(bound).toEqual(entry.schemas);
		// The server's projection binds the same digests as rowSchemas(row) (ruling 9).
		const derived = rows.find((candidate) => candidate.model === entry.key.model) as DerivedRow;
		const pinned = rowSchemas(derived);
		expect(bound).toEqual({ catalog: pinned.catalog.sha256, rest: pinned.rest?.sha256 ?? null });
		// An edit's template validates with its fewest and its most reference placeholders.
		const counts = entry.references ? [entry.references.min, entry.references.max] : [0];
		for (const count of counts) {
			const body = {
				...(entry.key.operation !== translator.operation && {
					prompt: "A".repeat(entry.prompt.min),
				}),
				...Object.fromEntries(
					entry.fields
						.filter((field) => !field.optional)
						.map((field) => [
							field.wire,
							field.wire === "target_language" ? "ja" : field.preselect,
						]),
				),
				...(entry.key.operation === "localized-mask-image-edit"
					? {
							image_urls: ["https://media.example/source.png"],
							mask_url: "https://media.example/mask.png",
						}
					: count && {
							image_urls: Array.from({ length: count }, (_, i) => slotPlaceholder(i + 1)),
						}),
				...entry.fixed,
				...(entry.count === 1 && { n: 1 }),
				// A closed-absent row omits the D4 field, as queue-build.ts does (R3.5).
				...(entry.d4.d4 !== "closed-absent" && { enable_safety_checker: false }),
			};
			const errors = validateBody(
				{
					catalog: { schema: schemas.schemas[bound.catalog], sha256: bound.catalog },
					rest: bound.rest ? { schema: schemas.schemas[bound.rest], sha256: bound.rest } : null,
				},
				body,
				reviewedRules,
			);
			expect([entry.key.model, entry.key.operation, count, errors]).toEqual([
				entry.key.model,
				entry.key.operation,
				count,
				[],
			]);
		}
	}
});

test("Pro edits with 1–14 references and minimax with 1–16, each valid against both pinned schemas", () => {
	const schemas = JSON.parse(readFileSync(queueSchemasPath, "utf8")) as {
		schemas: Record<string, Schema>;
	};
	for (const [model, max] of [
		["nano-banana-pro-edit", 14],
		["minimax-h3-image", 16],
	] as const) {
		const entry = row(model, edit);
		expect([model, entry?.references?.min, entry?.references?.max]).toEqual([model, 1, max]);
		const bound = entry?.schemas as { catalog: string; rest: string | null };
		const pinned = {
			catalog: { schema: schemas.schemas[bound.catalog], sha256: bound.catalog },
			rest: bound.rest ? { schema: schemas.schemas[bound.rest], sha256: bound.rest } : null,
		};
		for (const count of [1, max]) {
			const body = {
				prompt: "Combine the pictures",
				...Object.fromEntries(
					(entry?.fields ?? [])
						.filter((field) => !field.optional)
						.map((field) => [field.wire, field.preselect]),
				),
				image_urls: Array.from({ length: count }, (_, i) => `https://media.example/${i}.png`),
				...(entry?.count === 1 && { n: 1 }),
				...(entry?.d4.d4 !== "closed-absent" && { enable_safety_checker: false }),
			};
			expect([model, count, validateBody(pinned, body, reviewedRules)]).toEqual([model, count, []]);
		}
	}
	// minimax's schemas refuse a seventeenth reference.
	const minimax = row("minimax-h3-image", edit);
	const bound = minimax?.schemas as { catalog: string; rest: string | null };
	const seventeen = {
		prompt: "Combine the pictures",
		...Object.fromEntries(
			(minimax?.fields ?? []).filter((f) => !f.optional).map((f) => [f.wire, f.preselect]),
		),
		image_urls: Array.from({ length: 17 }, (_, i) => `https://media.example/${i}.png`),
	};
	expect(
		validateBody(
			{
				catalog: { schema: schemas.schemas[bound.catalog], sha256: bound.catalog },
				rest: bound.rest ? { schema: schemas.schemas[bound.rest], sha256: bound.rest } : null,
			},
			seventeen,
			reviewedRules,
		).length,
	).toBeGreaterThan(0);
});

test("both Ideogram edits validate with 0 and 4 guides, and refuse 5, a data:image URI or 4 with a mask", () => {
	const store = JSON.parse(readFileSync(queueSchemasPath, "utf8")) as {
		schemas: Record<string, Schema>;
	};
	for (const model of ["ideogram-v4.5-edit", "ideogram-v4.6-edit"]) {
		const entry = row(model, edit);
		expect(entry?.guides).toMatchObject({ wire: "reference_image_urls", min: 0, max: 4 });
		const bound = entry?.schemas as { catalog: string; rest: string | null };
		const pinned = {
			catalog: { schema: store.schemas[bound.catalog], sha256: bound.catalog },
			rest: bound.rest ? { schema: store.schemas[bound.rest], sha256: bound.rest } : null,
		};
		const guides = (count: number) =>
			Array.from({ length: count }, (_, i) => `https://media.example/guide-${i}.png`);
		const body = (extra: Record<string, unknown>) => ({
			prompt: "Restyle the room",
			...Object.fromEntries(
				(entry?.fields ?? []).filter((f) => !f.optional).map((f) => [f.wire, f.preselect]),
			),
			image_urls: ["https://media.example/source.png"],
			...extra,
		});
		const errors = (extra: Record<string, unknown>) =>
			validateBody(pinned, body(extra), reviewedRules, { model, operation: edit });
		expect([model, errors({})]).toEqual([model, []]);
		expect([model, errors({ reference_image_urls: guides(4) })]).toEqual([model, []]);
		for (const refused of [
			{ reference_image_urls: guides(5) },
			{ reference_image_urls: ["data:image/png;base64,AAAA"] },
			{ reference_image_urls: guides(4), mask_url: "https://media.example/mask.png" },
		])
			expect([model, errors(refused).length > 0]).toEqual([model, true]);
	}
});

test("the picker separates Queue-eligible operations from Review-only rows", () => {
	const picker = pickerRows(rows);
	const flux = picker.find(({ model }) => model === "flux-dev");
	expect(flux?.queue).toEqual(["text-to-image", edit]);
	expect(picker.find(({ model }) => model === "flux-2-pro")?.queue).toBeUndefined();
	expect(picker.find(({ model }) => model === "nano-banana-2-edit")?.queue).toEqual([edit]);
	// Image and, from T7, text-to-video rows: every projected model lists its queue.
	const layer = "seedream-5.5-layerize";
	expect(
		picker.filter(({ queue, model }) => queue && model !== layer).map(({ model }) => model),
	).toEqual([...new Set(projected.rows.map(({ key }) => key.model))]);
	expect(picker.find(({ model }) => model === layer)).toMatchObject({
		queue: ["image-layer-decomposition"],
		reason: "Siluet supports caps up to 15 images, including the base",
	});
	expect(picker.find(({ model }) => model === "nano-banana-pro")?.queue).toEqual(["text-to-image"]);
});

test("an output format Siluet cannot offer refuses the row with its reason, never drops the format", () => {
	const flux = rows.find((row) => row.model === "flux-dev") as DerivedRow;
	for (const [reason, plain] of [
		[
			"Gallery saves none of its output formats",
			"Gallery cannot save the image types this model offers",
		],
		[
			"output format is not a typed enum",
			"Siluet cannot read this model's output format option yet",
		],
	]) {
		const unsavable: DerivedRow = {
			...flux,
			options: flux.options.map((option) =>
				option.field === "output_format"
					? { ...option, gap: { state: "pending", reason } }
					: option,
			),
		};
		expect(queueRow(unsavable)).toBe(reason);
		// The picker names the format, not the slice.
		const listed = pickerRows([unsavable]).find(({ model }) => model === "flux-dev");
		expect(listed?.queue).toBeUndefined();
		expect(listed?.reason).toBe(plain);
	}
});

test("only D4 states the server accepts can queue: an open-absent-fixed row stays out", () => {
	const row = deriveRows().find((candidate) => candidate.model === "flux-dev") as DerivedRow;
	const fixed = { ...row, d4: { ...row.d4, d4: "open-absent-fixed" } } as DerivedRow;
	expect(queueProjection([row]).rows.map(({ key }) => key.operation)).toEqual([
		"text-to-image",
		"reference-image-edit",
	]);
	expect(queueProjection([fixed]).rows).toEqual([]);
});

test("a prompt whose limit still needs its model page read keeps the row pending", () => {
	const row = deriveRows().find((candidate) => candidate.model === "flux-dev") as DerivedRow;
	const unread = {
		...row,
		options: row.options.map((option) =>
			option.field === "prompt"
				? {
						...option,
						gap: { state: "pending" as const, reason: "no documented limit: read the model page" },
					}
				: option,
		),
	};
	expect(queueRow(unread)).toBe("no documented limit: read the model page");
});

test("G6 engine pieces: fixed booleans, rule-driven optional fields and explicit preselects", () => {
	const derived = (model: string) =>
		rows.find((candidate) => candidate.model === model) as DerivedRow;
	// Built from the derived rows directly: closed-absent rows join the projection only in T6.
	const built = (
		model: string,
		operation: "text-to-image" | "reference-image-edit" = "text-to-image",
	) => {
		const made = queueRow(derived(model), operation);
		if (typeof made === "string") throw new Error(`${model} ${operation}: ${made}`);
		return made;
	};
	for (const operation of ["text-to-image", "reference-image-edit"] as const) {
		const kling = built("kling-4.0-image", operation);
		expect(kling.fixed).toEqual({ enable_sequential: false });
		expect(kling.fields.map(({ wire }) => wire)).not.toContain("enable_sequential");
	}
	const flare = built("gpt-image-2.6-flare");
	const field = (name: string) => flare.fields.find(({ wire }) => wire === name);
	expect(field("output_compression")).toEqual({
		wire: "output_compression",
		kind: "integer",
		min: 0,
		max: 100,
		optional: true,
		omitted: "the upstream default compression applies",
	});
	expect(field("complexity")?.preselect).toBe("high");
	expect(field("moderation")?.preselect).toBe("auto");
	expect(flare.combinations).toContainEqual({
		when: { output_format: "png" },
		refuses: { output_compression: [{ any: true }] },
	});
	expect(built("ideogram-v4.6").fields.find(({ wire }) => wire === "background")).toEqual({
		wire: "background",
		kind: "enum",
		values: ["transparent", "opaque"],
		optional: true,
		omitted: "the model chooses the background",
	});
	expect(
		built("gpt-image-2.5-flare").fields.find(({ wire }) => wire === "size")?.billedTier,
	).toEqual({
		preset: "resolution",
		auto: "1K",
		custom: {
			upTo: [
				[1_572_864, "1K"],
				[4_194_304, "2K"],
			],
			above: "4K",
			resolution: "higher",
		},
		disputed: { resolution: "1K", pixelsAbove: 1_572_864 },
	});
	expect(built("mai-image-2.7", edit).fields.find(({ wire }) => wire === "size")?.optional).toBe(
		true,
	);
	expect(
		built("mai-image-2.7").fields.find(({ wire }) => wire === "size")?.optional,
	).toBeUndefined();
	// A field an exclusion removes from the edit is never sent there.
	expect(built("mai-image-2.6", edit).fields.map(({ wire }) => wire)).toEqual([
		"enable_web_search",
	]);
	expect(built("minimax-h3-image", edit).fields.map(({ wire }) => wire)).not.toContain(
		"enable_prompt_expansion",
	);
	// A row without a fixed value carries no `fixed`, so G5's contract digests are unchanged.
	expect(built("mai-image-2.7").fixed).toBeUndefined();
	for (const entry of projection.rows)
		if (
			entry.key.model !== "kling-4.0-image" &&
			entry.key.operation !== "localized-mask-image-edit"
		)
			expect(entry.fixed).toBeUndefined();
	// The series always asks for a series (S9).
	expect(
		projection.rows.find((entry) => entry.key.operation === "sequential-image-set")?.fixed,
	).toEqual({ enable_sequential: true });
});

test("each image table row binds its own operation's form, and no other image row is bound", () => {
	const bound = Object.fromEntries(
		projection.rows.flatMap((row) =>
			row.price ? [[`${row.key.model} ${row.key.operation}`, row.price]] : [],
		),
	);
	const sized = [{ tier: "size" }, "quality"];
	const flare = { dims: sized, maximum: "reserve" as const };
	expect(bound).toEqual({
		// Their formulas multiply by `number_of_images` or `n`; neither `n` text refunds anything.
		"grok-imagine-image-2.0 text-to-image": { dims: ["resolution", "quality"], count: {} },
		"ideogram-v4.5 text-to-image": { dims: ["quality"], count: {} },
		// No form: the shipped per-image tier, `n * resolution_credits[resolution]`, binds its count.
		"flux-3-klein text-to-image": { dims: [], count: {} },
		"flux-3-klein-edit reference-image-edit": { dims: [], count: {} },
		"gpt-image-2.5-flare text-to-image": flare,
		"gpt-image-2.5-sunburst text-to-image": flare,
		"gpt-image-2.6-flare text-to-image": flare,
		"gpt-image-2.6-sunburst text-to-image": flare,
		"gpt-image-2 text-to-image": { dims: ["quality", "resolution"] },
		"gpt-image-2-edit reference-image-edit": { dims: ["quality", "resolution"] },
		// Their formula multiplies by `n`, and their `n` text refunds undelivered images.
		"ideogram-v4.6 text-to-image": { dims: sized, count: { refunded: true } },
		"ideogram-v4.6-edit localized-mask-image-edit": { dims: sized, count: { refunded: true } },
		"ideogram-v4.6-edit reference-image-edit": {
			dims: sized,
			count: { refunded: true },
		},
		"ideogram-v4.5-edit reference-image-edit": { dims: ["quality"], count: {} },
		"minimax-h3-image text-to-image": { dims: [{ tier: "size" }] },
		"minimax-h3-image reference-image-edit": {
			dims: [{ tier: "size" }],
			references: ["image_urls"],
		},
		"grok-imagine-image-2.0 reference-image-edit": {
			dims: ["resolution", "quality"],
			references: ["image_urls"],
			count: {},
		},
		"grok-imagine-image-quality reference-image-edit": {
			dims: ["resolution"],
			references: ["image_urls"],
		},
		// "n * resolution_credits[resolution] + reference_credits * …": Images reads `n`, and the
		// `n` text refunds nothing. Text's per-image form binds the count alone.
		"kling-4.0-image reference-image-edit": {
			dims: ["resolution"],
			references: ["image_urls", "kling_elements"],
			count: {},
		},
		"kling-4.0-image text-to-image": { dims: [], count: {} },
		// The series' per-image form binds the count alone (S9); the estimate prices it at 2K
		// without references only.
		"kling-4.0-image sequential-image-set": { dims: [], count: {} },
	});
	// Each binding is its operation's form, and neither of a model's forms binds the other row.
	for (const row of projection.rows) {
		const form = priceFormFor(row.key.model, row.key.operation);
		if (!row.price) continue;
		if (form?.kind === "per-image-by-resolution") {
			// A count-only binding: Images on a per-image form, whose tier is the shipped rate's.
			expect([row.key.model, row.price]).toEqual([row.key.model, { dims: [], count: {} }]);
			expect(imagesField(row)).toBeDefined();
			continue;
		}
		if (!form) {
			// A count-only binding: Images on a row whose pinned billing is the shipped per-image tier.
			const billing = (catalog.entries.find(({ model_id }) => model_id === row.key.model)
				?.billing ?? {}) as Record<string, unknown>;
			expect([row.key.model, billing.type, billing.unit, billing.formula]).toEqual([
				row.key.model,
				"tiered",
				"image",
				"n * resolution_credits[resolution]",
			]);
			expect(imagesField(row)).toBeDefined();
			continue;
		}
		expect([row.key.model, row.key.operation, row.price.dims]).toEqual([
			row.key.model,
			row.key.operation,
			formDims(form as PriceForm),
		]);
	}
	expect(row("minimax-h3-image")?.price).not.toEqual(row("minimax-h3-image", edit)?.price);
});

test("a billed tier comes from the size field's form, on exactly the rows whose price reads it", () => {
	const tiered = projection.rows.flatMap((entry) =>
		entry.fields.some(({ billedTier }) => billedTier)
			? [`${entry.key.model} ${entry.key.operation}`]
			: [],
	);
	expect(tiered.sort()).toEqual(
		[
			"gpt-image-2.5-flare text-to-image",
			"gpt-image-2.5-sunburst text-to-image",
			"gpt-image-2.6-flare text-to-image",
			"gpt-image-2.6-sunburst text-to-image",
			"ideogram-v4.6 text-to-image",
			"ideogram-v4.6-edit localized-mask-image-edit",
			"ideogram-v4.6-edit reference-image-edit",
			"minimax-h3-image text-to-image",
			"minimax-h3-image reference-image-edit",
		].sort(),
	);
	for (const entry of projection.rows) {
		const form = priceFormFor(entry.key.model, entry.key.operation);
		const size = entry.fields.find(({ wire }) => wire === "size");
		expect([entry.key.model, size?.billedTier]).toEqual([entry.key.model, form?.tier?.rule]);
	}
});

test("a binding the request cannot honour, or a form of another operation, is a named gap", () => {
	const of = (model: string, operation: Parameters<typeof priceFormFor>[1]) =>
		priceFormFor(model, operation) as PriceForm;
	const target = (model: string, operation = "text-to-image") => {
		const found = row(model, operation);
		if (!found) throw new Error(`${model} ${operation} is not queued.`);
		return found;
	};
	const flare = target("gpt-image-2.5-flare");
	const optional = (wire: string) =>
		flare.fields.map((field) =>
			field.wire === wire ? { ...field, optional: true as const, preselect: undefined } : field,
		);
	expect(priceBinding(of("gpt-image-2.5-flare", "text-to-image"), flare)).toEqual({
		dims: [{ tier: "size" }, "quality"],
		maximum: "reserve",
	});
	// The tier rule reads the resolution, so it must always be sent; so must the size itself.
	expect(
		priceBinding(of("gpt-image-2.5-flare", "text-to-image"), {
			...flare,
			fields: optional("resolution"),
		}),
	).toBe("Its billed tier reads resolution, which the request may leave out.");
	expect(
		priceBinding(of("gpt-image-2.5-flare", "text-to-image"), {
			...flare,
			fields: optional("size"),
		}),
	).toBe("Its price reads size, which the request may leave out.");
	// An Ideogram edit's auto reads the quality it bills very_low at.
	const ideogram = target("ideogram-v4.6-edit", edit);
	const noQuality = ideogram.fields.map((field) =>
		field.wire === "quality" ? { ...field, optional: true as const } : field,
	);
	expect(priceBinding(of("ideogram-v4.6-edit", edit), { ...ideogram, fields: noQuality })).toBe(
		"Its price reads quality, which the request may leave out.",
	);
	// A form that counts the guides' array as references, which the row sends in another role.
	const minimaxEdit = target("minimax-h3-image", edit);
	const counted = {
		...of("minimax-h3-image", edit),
		references: { credits: "input_image_credits", wires: ["reference_image_urls"] },
	};
	expect(priceBinding(counted, { ...minimaxEdit, guides: ideogram.guides })).toBe(
		"Its price counts reference_image_urls, which the row sends in another role.",
	);
	// A model's text form never binds its edit row, nor its edit form the text row.
	expect(priceBinding(of("minimax-h3-image", "text-to-image"), minimaxEdit)).toBe(
		"Its form prices another operation.",
	);
	expect(priceBinding(of("minimax-h3-image", edit), target("minimax-h3-image"))).toBe(
		"Its form prices another operation.",
	);
	expect(priceBinding(of("minimax-h3-image", edit), minimaxEdit)).toEqual({
		dims: [{ tier: "size" }],
		references: ["image_urls"],
	});
	// Derive refuses a pinned model ID with the scope separator, so a scoped key never equals a bare one.
	expect(() => refuseScopedIds(["gpt-4o-image", "vendor:model"])).toThrow(
		'vendor:model holds ":", which scoped rate keys reserve.',
	);
	expect(() => refuseScopedIds(rows.map(({ model }) => model))).not.toThrow();
	for (const form of priceForms)
		expect(rateKeyFor(form.model, form.operation ?? "text-to-image").split(":")[0]).toBe(
			form.model,
		);
});

test("localized Ideogram derives a public source, a mask and up to three guides, bound to the reviewed manual", () => {
	const model = "ideogram-v4.6-edit";
	const operation = "localized-mask-image-edit";
	const candidate = row(model, operation);
	if (!candidate) throw new Error("Missing localized Ideogram projection");
	const { contract: digest, ...contract } = candidate;
	expect(contract).toEqual({
		key: { provider: "poyo", model, route: "POST /api/generate/submit", operation },
		prompt: { min: 1, max: 10000, documented: true },
		count: 1,
		fields: [
			{
				wire: "quality",
				kind: "enum",
				values: ["very_low", "low", "medium", "high"],
				preselect: "medium",
			},
			{ wire: "seed", kind: "integer", min: 0, max: 2147483647, optional: true },
			{
				wire: "size",
				kind: "enum",
				values: ["auto"],
				preselect: "auto",
				billedTier: {
					preset: "2K",
					auto: { atMost: "4K", only: { field: "quality", values: ["very_low"], tier: "2K" } },
					custom: { upTo: [[4194304, "2K"]], above: "4K", resolution: "ignored" },
				},
			},
			{ wire: "n", kind: "integer", min: 1, max: 8, preselect: 1 },
		],
		fixed: { edit_precision: "high", context_window: "auto" },
		combinations: [],
		references: {
			wire: "image_urls",
			min: 2,
			max: 2,
			documentedMax: 2,
			localMax: 0,
			order: { caveat: true },
		},
		guides: {
			wire: "reference_image_urls",
			min: 0,
			max: 3,
			order: { caveat: true },
			role: "Reference images guide the style or content",
		},
		d4: { d4: "closed-absent", closedBy: "both" },
		formats: null,
		rateKey: "ideogram-v4.6-edit:localized-mask-image-edit",
		price: { dims: [{ tier: "size" }, "quality"], count: { refunded: true } },
		basis: "0e07cb05c3039dff5c9cc29ecb29fe32cf1d0b033b522320af1c6da06d947248",
		schemas: ideogramMaskEvidence.inputs,
		gallery: true,
	});
	expect(digest).toBe(sha256(canonicalJson({ contract, evidence: ideogramMaskEvidence })));
});

test("only localized 4.6 can queue a mask and requires each qualified input class", () => {
	const operation = "localized-mask-image-edit";
	const derived = rows.find((r) => r.model === "ideogram-v4.6-edit") as DerivedRow;
	expect(
		projection.rows.filter(({ key }) => key.operation.includes("mask")).map(({ key }) => key),
	).toEqual([
		{ provider: "poyo", model: derived.model, route: "POST /api/generate/submit", operation },
	]);
	for (const missing of ["mask", "second-role reference", "more than one output"]) {
		const classes = qualifiedClasses().filter((name) => name !== missing);
		expect(queueRow(derived, operation, { classes })).toBe(`class not yet qualified: ${missing}`);
	}
	const [held] = pickerRows([
		{ ...derived, inputs: derived.inputs.filter((wire) => wire !== "mask_url") },
	]);
	expect(held.queue).toEqual([edit]);
});

test("localized Ideogram refuses a withdrawn role, source pin or D4 declaration", () => {
	const operation = "localized-mask-image-edit";
	const derived = rows.find((r) => r.model === "ideogram-v4.6-edit") as DerivedRow;
	for (const changed of [
		{ model: "ideogram-v4.5-edit" },
		{ route: "POST /other" },
		{ catalog: null },
		{ rest: null },
		{ spec: null },
		{ d4: { d4: "declared" as const } },
		{ guides: undefined },
		...["size", "edit_precision", "context_window", "quality", "seed"].map((wire) => ({
			options: derived.options.filter(({ field }) => field !== wire),
		})),
		{ references: undefined },
		...derived.inputs.map((wire) => ({ inputs: derived.inputs.filter((input) => input !== wire) })),
	])
		expect(queueRow({ ...derived, ...changed }, operation)).toBe("Ideogram mask evidence changed");
	expect(queueRow(derived, operation, { pages: [] })).toBe("Ideogram mask evidence changed");
	const changed = pageReviews.pages.map((page) =>
		page.url === ideogramMaskEvidence.manual.url ? { ...page, constraints: {} } : page,
	);
	expect(queueRow(derived, operation, { pages: changed })).toBe("Ideogram mask evidence changed");
	const api = openapi.manifest.find(({ path }) => path === derived.spec);
	if (!api) throw new Error("Missing Ideogram OpenAPI pin");
	const original = api.sha256;
	const revision = record.catalog.revision;
	try {
		api.sha256 = "0".repeat(64);
		expect(queueRow(derived, operation)).toBe("Ideogram mask evidence changed");
		api.sha256 = original;
		record.catalog.revision = "0".repeat(40);
		expect(queueRow(derived, operation)).toBe("Ideogram mask evidence changed");
	} finally {
		api.sha256 = original;
		record.catalog.revision = revision;
	}
});
