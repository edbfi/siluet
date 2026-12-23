import { expect, test } from "bun:test";
import catalog from "../../../../scripts/media-catalog/sources/poyo-51e1b35.json";
import openapi from "../../../../scripts/media-catalog/sources/poyo-openapi-2026-12-22.json";
import { reviewedRules } from "../../server/providers/poyo/catalog/rules";
import schemas from "../../server/providers/poyo/queue-schemas.json";
import { canonicalJson } from "../media-catalog/canonical";
import { customClass } from "../media-catalog/eligibility";
import { imagesField } from "../media-catalog/image-counts";
import { queueRowFor, poyoQueueRows as queueRows } from "../media-catalog/image-queue";
import type { ImageQueueOperation, ImageQueueRow } from "../media-catalog/queue-row";
import { type RowSchemas, type Schema, validateBody } from "../media-catalog/schema";
import {
	chooseOption,
	createDerivedDraft,
	type DerivedDraft,
	fieldLabel,
	optionalHelp,
	resetAnnouncement,
	validateDerivedDraft,
} from "./derived";
import { fillTemplate } from "./derived-request";
import { refusedValues } from "./derived-review";
import { slotPlaceholder } from "./file-edit";
import { buildPoyoDerivedTemplate } from "./poyo-derived";
import { createImageReview } from "./review";

const rows = queueRows;
/** A queue row by its full key, never by projection order. */
const row = (model: string, operation: ImageQueueOperation = "text-to-image") => {
	const found = rows.find(
		(entry) => entry.key.model === model && entry.key.operation === operation,
	);
	if (!found) throw new Error(`${model} ${operation} is not a queue row.`);
	return found;
};
const prompt = "A lighthouse on a cliff at dusk";
const draft = (model: string, change: Partial<DerivedDraft> = {}): DerivedDraft => ({
	...createDerivedDraft(row(model)),
	prompt,
	...change,
});
const errors = (target: ImageQueueRow, value: unknown) => {
	const result = validateDerivedDraft(target, value);
	return result.ok ? null : result.errors;
};

// A fresh fixture shaped like qwen-image-2.1's row, which queues once booleans and integers
// qualify: a combination rule, a boolean and an optional unbounded seed.
const qwen: ImageQueueRow = {
	...row("seedream-5.0-flash"),
	key: { ...row("seedream-5.0-flash").key, model: "fixture-qwen" },
	prompt: { min: 1, max: 5000, documented: true },
	count: null,
	fields: [
		{ wire: "background", kind: "enum", values: ["opaque", "transparent"], preselect: "opaque" },
		{ wire: "output_format", kind: "enum", values: ["png", "webp", "jpeg"], preselect: "png" },
		{ wire: "prompt_extend", kind: "boolean", preselect: true },
		{ wire: "seed", kind: "integer", optional: true },
	],
	combinations: [{ when: { background: "transparent" }, refuses: { output_format: ["jpeg"] } }],
	d4: { d4: "declared" },
};

// Fresh fixture edit rows on the wan-2.7-image and flux-3-klein-edit schemas: ordered 1–4 and
// 1–10 references, as their rows derive them. The shipped row promises order without its quote.
const edit = (base: ImageQueueRow, model: string, max: number): ImageQueueRow => ({
	...base,
	key: { ...base.key, model, operation: "reference-image-edit" },
	references: {
		wire: "image_urls",
		min: 1,
		max,
		documentedMax: max,
		order: { promised: true },
	},
	rateKey: null,
});
const wanEdit = edit(row("wan-2.7-image"), "wan-2.7-image", 4);
const kleinEdit = edit(
	{
		...row("flux-3-klein"),
		fields: row("flux-3-klein").fields.filter(({ wire }) => wire !== "size"),
	},
	"flux-3-klein-edit",
	10,
);
const editDraft = (target: ImageQueueRow, references: unknown, change: object = {}) => ({
	...createDerivedDraft(target),
	prompt,
	references,
	...change,
});

test("an edit draft is strict: its range, at most 10 local files, no duplicates and only public URLs", () => {
	expect(createDerivedDraft(wanEdit)).toMatchObject({
		operation: "reference-image-edit",
		references: [],
	});
	expect(errors(wanEdit, editDraft(wanEdit, urls(1)))).toBeNull();
	expect(errors(wanEdit, editDraft(wanEdit, urls(4)))).toBeNull();
	for (const count of [0, 5])
		expect(errors(wanEdit, editDraft(wanEdit, urls(count)))).toEqual({
			references: "Add 1–4 reference images.",
		});
	// A row that takes exactly one reference names one count, not a range.
	const oneEdit = edit(row("wan-2.7-image"), "fixture-one-reference", 1);
	expect(errors(oneEdit, editDraft(oneEdit, urls(0)))).toEqual({
		references: "Add 1 reference image.",
	});
	expect(errors(wanEdit, editDraft(wanEdit, [...urls(1), ...urls(1)]))).toEqual({
		references: "Reference image 2 repeats reference image 1.",
	});
	for (const url of [
		"http://localhost/a.png",
		"https://user:pass@media.example.com/a.png",
		"ftp://media.example.com/a.png",
		slotPlaceholder(1),
	])
		expect(errors(wanEdit, editDraft(wanEdit, [{ kind: "url", url }]))).toEqual({
			references:
				"Reference image 1. Enter a public HTTP or HTTPS URL without a username or password.",
		});
	// Local files take their slots; ten at most, and more than the row's range is refused.
	const files = (count: number) => Array.from({ length: count }, () => ({ kind: "file" }));
	expect(errors(kleinEdit, editDraft(kleinEdit, [...urls(1), ...files(9)]))).toBeNull();
	expect(errors(kleinEdit, editDraft(kleinEdit, files(11)))).toEqual({
		references: "Add 1–10 reference images.",
	});
	// On a 16-reference row, 10 files and 6 URLs fit; an 11th file names the upload limit (S:59).
	const sixteen = edit(row("flux-3-klein"), "fixture-sixteen-references", 16);
	expect(errors(sixteen, editDraft(sixteen, [...files(10), ...urls(6)]))).toBeNull();
	expect(errors(sixteen, editDraft(sixteen, urls(16)))).toBeNull();
	expect(errors(sixteen, editDraft(sixteen, [...urls(5), ...files(11)]))).toEqual({
		references:
			"Poyo.ai takes at most 10 uploaded files in one request. Replace 1 of them with public image links.",
	});
	expect(errors(sixteen, editDraft(sixteen, files(16)))).toEqual({
		references:
			"Poyo.ai takes at most 10 uploaded files in one request. Replace 6 of them with public image links.",
	});
	expect(errors(sixteen, editDraft(sixteen, urls(17)))).toEqual({
		references: "Add 1–16 reference images.",
	});
	for (const bad of [
		{ kind: "file", name: "x" },
		{ kind: "url" },
		"https://media.example.com/a.png",
	])
		expect(errors(wanEdit, editDraft(wanEdit, [bad]))).toEqual({
			references:
				"Reference image 1. Enter a public HTTP or HTTPS URL without a username or password.",
		});
	// A text-to-image row takes no references, and an edit row needs them.
	expect(errors(row("wan-2.7-image"), { ...draft("wan-2.7-image"), references: urls(1) })).toEqual({
		draft: "Choose an image model and its options again.",
	});
	const { references: _references, ...bare } = editDraft(wanEdit, urls(1));
	expect(errors(wanEdit, bare)).toEqual({ draft: "Choose an image model and its options again." });
});

test("an edit sends image_urls in slot order with n: 1; a file slot holds its placeholder until filled", () => {
	const valid = validateDerivedDraft(wanEdit, editDraft(wanEdit, urls(3)));
	if (!valid.ok) throw new Error(JSON.stringify(valid.errors));
	expect(buildPoyoDerivedTemplate(wanEdit, valid.draft).body.input).toEqual({
		prompt,
		...valid.draft.options,
		image_urls: urls(3).map(({ url }) => url),
		n: 1,
		enable_safety_checker: false,
	});
	const mixed = validateDerivedDraft(
		kleinEdit,
		editDraft(kleinEdit, [{ kind: "file" }, ...urls(1), { kind: "file" }]),
	);
	if (!mixed.ok) throw new Error(JSON.stringify(mixed.errors));
	// A request with file slots is only a template.
	const template = buildPoyoDerivedTemplate(kleinEdit, mixed.draft);
	expect(template.body.input.image_urls).toEqual([
		slotPlaceholder(1),
		"https://media.example.com/0.png",
		slotPlaceholder(3),
	]);
	const filled = fillTemplate(template, {
		1: "https://files.poyo.ai/a.png",
		3: "https://files.poyo.ai/c.png",
	});
	expect(filled?.body.input.image_urls).toEqual([
		"https://files.poyo.ai/a.png",
		"https://media.example.com/0.png",
		"https://files.poyo.ai/c.png",
	]);
	expect(fillTemplate(template, { 1: "https://files.poyo.ai/a.png" })).toBeNull();
	// Filling never changes the template itself.
	expect(template.body.input.image_urls?.[0]).toBe(slotPlaceholder(1));
});

const bria: ImageQueueRow = {
	...row("seedream-5.0-flash"),
	key: {
		...row("seedream-5.0-flash").key,
		model: "fixture-removal",
		operation: "image-background-removal",
	},
	prompt: { min: 1, max: 2000, documented: true, optional: true },
	count: null,
	fields: [],
	combinations: [],
	references: {
		wire: "image_urls",
		min: 1,
		max: 1,
		documentedMax: 1,
		order: { caveat: true },
	},
	rateKey: null,
};

test("an optional prompt is omitted when empty, and kept within its limit when given", () => {
	const empty = validateDerivedDraft(bria, editDraft(bria, urls(1), { prompt: "  " }));
	if (!empty.ok) throw new Error(JSON.stringify(empty.errors));
	const request = buildPoyoDerivedTemplate(bria, empty.draft);
	expect(request.body.input).toEqual({
		image_urls: ["https://media.example.com/0.png"],
		enable_safety_checker: false,
	});
	// A closed-absent row omits the D4 field.
	const closed = { ...bria, d4: { d4: "closed-absent", closedBy: "api" } } as ImageQueueRow;
	expect(buildPoyoDerivedTemplate(closed, empty.draft).body.input).toEqual({
		image_urls: ["https://media.example.com/0.png"],
	});
	expect(errors(bria, editDraft(bria, urls(1), { prompt: "𝄞".repeat(2000) }))).toBeNull();
	expect(errors(bria, editDraft(bria, urls(1), { prompt: "a".repeat(2001) }))).toEqual({
		prompt: "Use up to 2,000 characters for this model, or leave the prompt empty.",
	});
	// Review of a body without a prompt redacts nothing and does not throw.
	const review = createImageReview(
		{
			provider: "poyo",
			operation: "edit",
			references: [
				{ kind: "url", url: "https://media.example.com/0.png", hostname: "media.example.com" },
			],
		},
		request,
	);
	expect(JSON.stringify(review)).not.toContain("media.example.com/0.png");
});

test("a new draft starts on each field's preselected value and leaves an optional seed out", () => {
	expect(createDerivedDraft(row("seedream-4.5"))).toEqual({
		model: "seedream-4.5",
		operation: "text-to-image",
		prompt: "",
		// Its largest tier (G16), and one image (S5).
		options: { size: "4K", n: 1 },
	});
	expect(createDerivedDraft(qwen).options).toEqual({
		background: "opaque",
		output_format: "png",
		prompt_extend: true,
	});
});

test("the draft takes only its own keys, its own fields and their offered values", () => {
	const ok = draft("kling-o3-image");
	expect(errors(row("kling-o3-image"), ok)).toBeNull();
	expect(errors(row("kling-o3-image"), { ...ok, extra: 1 })).toEqual({
		draft: "Choose an image model and its options again.",
	});
	expect(errors(row("kling-o3-image"), { ...ok, model: "kling-o3-image-edit" })).toEqual({
		draft: "Choose an image model and its options again.",
	});
	expect(errors(row("kling-o3-image"), { ...ok, options: { ...ok.options, seed: 2 } })).toEqual({
		options: "Use only this model's options.",
	});
	// S6 offers Images 1–9; a count outside them is refused by its own field.
	expect(errors(row("kling-o3-image"), { ...ok, options: { ...ok.options, n: 10 } })).toEqual({
		n: "Use a whole number from 1 to 9 for images.",
	});
	// Every non-optional field is sent explicitly, so the draft must carry it.
	const { size: _size, ...withoutSize } = ok.options;
	expect(errors(row("kling-o3-image"), { ...ok, options: withoutSize })).toEqual({
		size: "Choose a size this model offers.",
	});
	expect(
		errors(row("kling-o3-image"), { ...ok, options: { ...ok.options, size: "auto" } }),
	).toEqual({
		size: "Choose a size this model offers.",
	});
	// G13 offers the 4K tier; a tier the model does not offer is refused.
	expect(
		errors(row("kling-o3-image"), { ...ok, options: { ...ok.options, resolution: "4K" } }),
	).toBeNull();
	expect(
		errors(row("kling-o3-image"), { ...ok, options: { ...ok.options, resolution: "8K" } }),
	).toEqual({ resolution: "Choose a resolution this model offers." });
	expect(errors(row("kling-o3-image"), Object.create(ok))).toEqual({
		draft: "Choose an image model and its options again.",
	});
});

test("seed is omitted when empty and refused as a float or an unsafe integer", () => {
	const base = { ...createDerivedDraft(qwen), prompt };
	expect(errors(qwen, base)).toBeNull();
	expect(errors(qwen, { ...base, options: { ...base.options, seed: 42 } })).toBeNull();
	expect(errors(qwen, { ...base, options: { ...base.options, seed: -7 } })).toBeNull();
	for (const seed of [1.5, 2 ** 53, "42", null, Number.NaN])
		expect(errors(qwen, { ...base, options: { ...base.options, seed } })).toEqual({
			seed: "Use a whole number seed, or leave it empty.",
		});
	const validated = validateDerivedDraft(qwen, base);
	if (!validated.ok) throw new Error("Expected a valid draft.");
	expect(buildPoyoDerivedTemplate(qwen, validated.draft).body.input).not.toHaveProperty("seed");
	const seeded = validateDerivedDraft(qwen, { ...base, options: { ...base.options, seed: 42 } });
	if (!seeded.ok) throw new Error("Expected a valid draft.");
	expect(buildPoyoDerivedTemplate(qwen, seeded.draft).body.input).toMatchObject({ seed: 42 });
});

test("n: 1 is sent only where the row has a count field, and the D4 field always as false", () => {
	const valid = (target: ImageQueueRow, value: DerivedDraft) => {
		const result = validateDerivedDraft(target, value);
		if (!result.ok) throw new Error(JSON.stringify(result.errors));
		return buildPoyoDerivedTemplate(target, result.draft);
	};
	const flux = valid(row("flux-dev"), draft("flux-dev"));
	expect(flux).toEqual({
		method: "POST",
		url: "https://api.poyo.ai/api/generate/submit",
		body: {
			model: "flux-dev",
			input: { prompt, size: "1:1", output_format: "png", n: 1, enable_safety_checker: false },
		},
	});
	const flash = valid(row("seedream-5.0-flash"), draft("seedream-5.0-flash"));
	expect(flash.body.input).not.toHaveProperty("n");
	expect(flash.body.input.enable_safety_checker).toBe(false);
	expect(Object.keys(flash.body.input)).toEqual([
		"prompt",
		"output_format",
		"resolution",
		"size",
		"enable_safety_checker",
	]);
});

test("Images on Ideogram 4.6 sends `n` as chosen, last before nothing else, and refuses values outside 1–8", () => {
	const text = row("ideogram-v4.6");
	const start = draft("ideogram-v4.6");
	expect(start.options.n).toBe(1);
	const body = (n: unknown) => {
		const result = validateDerivedDraft(text, { ...start, options: { ...start.options, n } });
		return result.ok ? buildPoyoDerivedTemplate(text, result.draft).body : result.errors;
	};
	for (const n of [1, 2, 8])
		expect(body(n)).toEqual({
			model: "ideogram-v4.6",
			input: { prompt, quality: "medium", size: "auto", n },
		});
	expect(Object.keys((body(8) as { input: object }).input)).toEqual([
		"prompt",
		"quality",
		"size",
		"n",
	]);
	for (const n of [0, 9, 1.5, "2", null])
		expect(body(n)).toEqual({ n: "Use a whole number from 1 to 8 for images." });
	// A draft from before Images omits `n`, which meant one image; an explicit bad count still fails.
	const { n: _omitted, ...prior } = start.options;
	const priorDraft = validateDerivedDraft(text, { ...start, options: prior });
	if (!priorDraft.ok) throw new Error(JSON.stringify(priorDraft.errors));
	expect(buildPoyoDerivedTemplate(text, priorDraft.draft).body.input.n).toBe(1);
	expect(
		validateDerivedDraft(text, { ...start, options: { ...prior, n: undefined } }),
	).toMatchObject({ ok: false });
	// The edit sends its references and guides before `n`.
	const edit = row("ideogram-v4.6-edit", "reference-image-edit");
	const editDraft = {
		...createDerivedDraft(edit),
		prompt,
		references: [{ kind: "url" as const, url: "https://example.com/source.png" }],
		guides: [{ kind: "url" as const, url: "https://example.com/guide.png" }],
	};
	const validated = validateDerivedDraft(edit, {
		...editDraft,
		options: { ...editDraft.options, n: 8 },
	});
	if (!validated.ok) throw new Error(JSON.stringify(validated.errors));
	expect(Object.keys(buildPoyoDerivedTemplate(edit, validated.draft).body.input).slice(-3)).toEqual(
		["image_urls", "reference_image_urls", "n"],
	);
	expect(buildPoyoDerivedTemplate(edit, validated.draft).body.input.n).toBe(8);
	// A row without Images refuses `n` as an option and keeps its pinned `n: 1`.
	expect(
		validateDerivedDraft(row("flux-dev"), {
			...draft("flux-dev"),
			options: { ...draft("flux-dev").options, n: 2 },
		}),
	).toEqual({ ok: false, errors: { options: "Use only this model's options." } });
});

test("Images on Kling 4.0 text and edit sends 1–9 with enable_sequential false, and leaves 10 to the series", () => {
	const reference = [{ kind: "url" as const, url: "https://example.com/source.png" }];
	for (const operation of ["text-to-image", "reference-image-edit"] as const) {
		const target = row("kling-4.0-image", operation);
		const start = {
			...createDerivedDraft(target),
			prompt,
			...(operation === "reference-image-edit" && { references: reference }),
		};
		expect(start.options).toEqual({ resolution: "8K", size: "1:1", n: 1 });
		const body = (n: unknown) => {
			const result = validateDerivedDraft(target, { ...start, options: { ...start.options, n } });
			return result.ok ? buildPoyoDerivedTemplate(target, result.draft).body : result.errors;
		};
		for (const n of [1, 2, 9])
			expect(body(n)).toEqual({
				model: "kling-4.0-image",
				input: {
					prompt,
					resolution: "8K",
					size: "1:1",
					enable_sequential: false,
					...(operation === "reference-image-edit" && { image_urls: [reference[0].url] }),
					n,
				},
			});
		for (const n of [0, 10, 1.5, "2", null])
			expect([operation, body(n)]).toEqual([
				operation,
				{ n: "Use a whole number from 1 to 9 for images." },
			]);
	}
});

test("a count with no documented maximum keeps one image: `n: 1` on the wire and no Images (S8)", () => {
	const noMaximum: [string, ImageQueueOperation][] = [
		["flux-dev", "text-to-image"],
		["flux-dev", "reference-image-edit"],
		["flux-schnell", "text-to-image"],
		["grok-imagine-image-quality", "text-to-image"],
		["grok-imagine-image-quality", "reference-image-edit"],
	];
	for (const [model, operation] of noMaximum) {
		const target = row(model, operation);
		expect(target.count).toBe(1);
		expect(imagesField(target)).toBeUndefined();
		const start =
			operation === "text-to-image"
				? draft(model)
				: editDraft(target, urls(target.references?.min ?? 1));
		const valid = validateDerivedDraft(target, start);
		if (!valid.ok) throw new Error(JSON.stringify(valid.errors));
		expect(buildPoyoDerivedTemplate(target, valid.draft).body.input.n).toBe(1);
		expect(validateDerivedDraft(target, { ...start, options: { ...start.options, n: 2 } })).toEqual(
			{ ok: false, errors: { options: "Use only this model's options." } },
		);
	}
});

test("S2's, S4's, S6's and S7's Images rows start on one image, send `n` before the D4 field, and refuse values outside their documented range", () => {
	const cases = [
		["flux-3-klein", "text-to-image", 4],
		["flux-3-klein-edit", "reference-image-edit", 4],
		["grok-imagine-image-2.0", "text-to-image", 4],
		["grok-imagine-image-2.0", "reference-image-edit", 4],
		["ideogram-v4.5", "text-to-image", 8],
		["ideogram-v4.5-edit", "reference-image-edit", 8],
		["gpt-4o-image", "text-to-image", 4],
		["gpt-4o-image", "reference-image-edit", 4],
		["gpt-4o-image-edit", "reference-image-edit", 4],
		["gpt-image-1.5", "text-to-image", 4],
		["gpt-image-1.5", "reference-image-edit", 4],
		["gpt-image-1.5-edit", "reference-image-edit", 4],
		["kling-o1-image-edit", "reference-image-edit", 9],
		["kling-o3-image", "text-to-image", 9],
		["kling-o3-image-edit", "reference-image-edit", 9],
		["wan-2.7-image", "text-to-image", 4],
		["wan-2.7-image", "reference-image-edit", 4],
		["wan-2.7-image-pro", "text-to-image", 4],
		["wan-2.7-image-pro", "reference-image-edit", 4],
	] as const;
	for (const [model, operation, max] of cases) {
		const target = row(model, operation);
		const start = {
			...createDerivedDraft(target),
			prompt,
			...(operation === "reference-image-edit" && {
				references: [{ kind: "url" as const, url: "https://example.com/source.png" }],
			}),
		};
		expect([model, start.options.n]).toEqual([model, 1]);
		const body = (n: unknown) => {
			const result = validateDerivedDraft(target, { ...start, options: { ...start.options, n } });
			return result.ok ? buildPoyoDerivedTemplate(target, result.draft).body.input : result.errors;
		};
		for (const n of [1, 2, max]) {
			const input = body(n) as Record<string, unknown>;
			expect([model, operation, input.n]).toEqual([model, operation, n]);
			// `n` follows the references and precedes only the D4 field where the row sends it.
			const keys = Object.keys(input);
			expect(keys.slice(keys.indexOf("n") + 1)).toEqual(
				target.d4.d4 === "closed-absent" ? [] : ["enable_safety_checker"],
			);
		}
		for (const n of [0, max + 1, 2.5, "2", null])
			expect([model, operation, body(n)]).toEqual([
				model,
				operation,
				{ n: `Use a whole number from 1 to ${max} for images.` },
			]);
	}
});

test("S5's Seedream Images rows offer 1 to their page's maximum, and Seedream 4 caps references plus images at 15", () => {
	const cases = [
		["seedream-4", "text-to-image", 15],
		["seedream-4-edit", "reference-image-edit", 15],
		["seedream-4.5", "text-to-image", 6],
		["seedream-4.5-edit", "reference-image-edit", 6],
		["seedream-5.0-lite", "text-to-image", 15],
		["seedream-5.0-lite-edit", "reference-image-edit", 15],
	] as const;
	const body = (target: ImageQueueRow, n: unknown, references = 1) => {
		const start = createDerivedDraft(target);
		const result = validateDerivedDraft(target, {
			...start,
			prompt,
			options: { ...start.options, n },
			...(target.references && { references: urls(references) }),
		});
		return result.ok ? buildPoyoDerivedTemplate(target, result.draft).body.input : result.errors;
	};
	for (const [model, operation, max] of cases) {
		const target = row(model, operation);
		expect([model, createDerivedDraft(target).options.n]).toEqual([model, 1]);
		// With its one reference, Seedream 4's edit reaches 14 (below).
		const most = model === "seedream-4-edit" ? max - 1 : max;
		for (const n of [1, 2, most])
			expect([model, (body(target, n) as Record<string, unknown>).n]).toEqual([model, n]);
		for (const n of [0, max + 1, 2.5, "2", null])
			expect([model, body(target, n)]).toEqual([
				model,
				{ n: `Use a whole number from 1 to ${max} for images.` },
			]);
	}
	// `seedream-4.md:26`: "The total of `image_urls` plus `n` must not exceed `15`."
	const seedream4 = row("seedream-4-edit", "reference-image-edit");
	expect((body(seedream4, 5, 10) as Record<string, unknown>).n).toBe(5);
	expect((body(seedream4, 14, 1) as Record<string, unknown>).n).toBe(14);
	expect(body(seedream4, 6, 10)).toEqual({
		n: "Use at most 5 images with 10 reference images. This model takes at most 15 references and images together.",
	});
	expect(body(seedream4, 15, 1)).toEqual({
		n: "Use at most 14 images with 1 reference image. This model takes at most 15 references and images together.",
	});
	// Seedream 5.0 Lite states no combined rule: 10 references and 15 images validate.
	const lite = row("seedream-5.0-lite-edit", "reference-image-edit");
	expect((body(lite, 15, 10) as Record<string, unknown>).n).toBe(15);
	expect(
		validateBody(
			pinned("seedream-4-edit"),
			{
				prompt,
				size: "1:1",
				resolution: "4K",
				image_urls: urls(10).map(({ url }) => url),
				n: 6,
			},
			reviewedRules,
			{ model: "seedream-4-edit", operation: "reference-image-edit" },
		),
	).toEqual(
		["catalog", "API"].map(
			(source) => `${source}: image_urls with n exceeds the documented total of 15`,
		),
	);
});

test("a prompt outside its limit in code points is refused, at the 5,000 envelope where undocumented", () => {
	const gpt = row("gpt-4o-image");
	expect(gpt.prompt).toEqual({ min: 1, max: 1000, documented: true });
	expect(errors(gpt, draft("gpt-4o-image", { prompt: "𝄞".repeat(1000) }))).toBeNull();
	expect(errors(gpt, draft("gpt-4o-image", { prompt: "𝄞".repeat(1001) }))).toEqual({
		prompt: "Use 1–1,000 characters for this model.",
	});
	expect(errors(gpt, draft("gpt-4o-image", { prompt: "   " }))).toEqual({
		prompt: "Use 1–1,000 characters for this model.",
	});
	const flux = row("flux-dev");
	expect(errors(flux, draft("flux-dev", { prompt: "a".repeat(5000) }))).toBeNull();
	expect(errors(flux, draft("flux-dev", { prompt: "a".repeat(5001) }))).toEqual({
		prompt: "Use 1–5,000 characters for this model.",
	});
	const longer = { ...flux, prompt: { min: 3, max: 10, documented: true } };
	expect(errors(longer, { ...draft("flux-dev"), prompt: "ab" })).toEqual({
		prompt: "Use 3–10 characters for this model.",
	});
});

test("Kling lowers its prompt cap when the eighth reference is present", () => {
	const kling = queueRowFor({
		provider: "toapis",
		model: "kling-image-4.0",
		route: "POST /v1/images/generations",
		operation: "reference-image-edit",
	});
	if (!kling) throw new Error("Missing the ToAPIs Kling edit row.");
	const references = [...urls(7), { kind: "file" as const }];
	const valid = { ...createDerivedDraft(kling, "𝄞".repeat(4200)), references };
	const tooLong = { ...valid, prompt: `  ${valid.prompt}𝄞  ` };
	expect(errors(kling, { ...tooLong, references: references.slice(0, 7) })).toBeNull();
	expect(errors(kling, valid)).toBeNull();
	expect(errors(kling, tooLong)).toEqual({
		prompt: "Use 1–4,200 characters for this model.",
	});
});

test("a refused combination and a custom flux-3-klein size at the wrong tier are refused before Review", () => {
	const base = { ...createDerivedDraft(qwen), prompt };
	expect(
		errors(qwen, {
			...base,
			options: { ...base.options, background: "transparent", output_format: "jpeg" },
		}),
	).toEqual({ output_format: "This model does not offer jpeg with a transparent background." });
	expect(
		errors(qwen, {
			...base,
			options: { ...base.options, background: "transparent", output_format: "png" },
		}),
	).toBeNull();
	const klein = draft("flux-3-klein");
	expect(
		errors(row("flux-3-klein"), {
			...klein,
			options: { ...klein.options, size: "1536x1024", resolution: "1K" },
		}),
	).toEqual({ resolution: "This model does not offer 1K with a 1536x1024 size." });
	expect(
		errors(row("flux-3-klein"), {
			...klein,
			options: { ...klein.options, size: "1536x1024", resolution: "2K" },
		}),
	).toBeNull();
	expect(
		errors(row("flux-3-klein"), {
			...klein,
			options: { ...klein.options, size: "1530x1024", resolution: "2K" },
		}),
	).toEqual({ size: "Use a listed size or a WIDTHxHEIGHT within this model's documented range." });
});

const pinned = (model: string): RowSchemas => {
	const sha = (value: unknown) =>
		new Bun.CryptoHasher("sha256").update(canonicalJson(value)).digest("hex");
	const entry = catalog.entries.find((item) => item.model_id === model);
	if (!entry) throw new Error(`No catalog entry for ${model}.`);
	const api = (openapi.models as Record<string, { input: string }>)[model];
	return {
		catalog: { schema: entry.input_schema as Schema, sha256: sha(entry.input_schema) },
		rest: api
			? { schema: (openapi.schemas as Record<string, Schema>)[api.input], sha256: api.input }
			: null,
	};
};

const urls = (count: number) =>
	Array.from({ length: count }, (_, i) => ({
		kind: "url" as const,
		url: `https://media.example.com/${i}.png`,
	}));

/** Each body a row can start from: one per text-to-image draft, and the fewest and most references of an edit. */
function startingBodies(target: ImageQueueRow) {
	// O3 text takes a list only with elements, which kling-named.test.ts builds.
	const counts = target.references?.max
		? [target.references.min, target.references.max]
		: [undefined];
	return counts.map((count) => {
		const value = {
			...createDerivedDraft(target, prompt),
			...(target.key.operation === "image-translation" && {
				options: { source_language: "auto", target_language: "ja" },
			}),
			...(count !== undefined && { references: urls(count) }),
		};
		const result = validateDerivedDraft(target, value);
		if (!result.ok) throw new Error(`${target.key.model}: ${JSON.stringify(result.errors)}`);
		return buildPoyoDerivedTemplate(target, result.draft).body.input;
	});
}

test("every queue row's built body validates against both of its schemas", () => {
	const bound = schemas as unknown as {
		rows: Record<string, { catalog: string; rest: string | null }>;
		schemas: Record<string, Schema>;
	};
	for (const target of rows) {
		const { catalog: c, rest: r } = bound.rows[`${target.key.model} ${target.key.operation}`];
		for (const body of startingBodies(target))
			expect([
				target.key.model,
				validateBody(
					{
						catalog: { schema: bound.schemas[c], sha256: c },
						rest: r ? { schema: bound.schemas[r], sha256: r } : null,
					},
					body,
					reviewedRules,
				),
			]).toEqual([target.key.model, []]);
	}
	// Fixture edit rows on pinned schemas exercise the edit branch: both counts validate.
	for (const target of [wanEdit, kleinEdit])
		for (const body of startingBodies(target))
			expect([
				target.key.model,
				validateBody(pinned(target.key.model), body, reviewedRules),
			]).toEqual([target.key.model, []]);
	// qwen-image-2.1's own schemas refuse the fixture's refused pair as well.
	expect(
		validateBody(pinned("qwen-image-2.1"), {
			prompt,
			background: "transparent",
			output_format: "jpeg",
		}),
	).not.toEqual([]);
});

test("Nano Banana 3 refuses a transparent JPEG in the composer and at Queue, on both modes", () => {
	// Its schemas: "Use transparent at 1K, 2K, or 4K with output_format png" (catalog) and "Pair
	// transparent with 1K, 2K, or 4K resolution and output_format png" (REST).
	for (const operation of ["text-to-image", "reference-image-edit"] as const) {
		const target = row("nano-banana-3", operation);
		expect(target.combinations).toContainEqual({
			when: { background: "transparent" },
			refuses: { output_format: ["jpeg"] },
		});
		const base = { ...createDerivedDraft(target), prompt };
		const references =
			operation === "reference-image-edit"
				? { references: [{ kind: "url", url: "https://example.com/source.png" }] }
				: {};
		const chosen = (output_format: string) => ({
			...base,
			...references,
			options: { ...base.options, background: "transparent", output_format },
		});
		expect([operation, errors(target, chosen("jpeg"))]).toEqual([
			operation,
			{ output_format: "This model does not offer jpeg with a transparent background." },
		]);
		expect([operation, errors(target, chosen("png"))]).toEqual([operation, null]);
		const body = (output_format: string) => ({
			prompt,
			background: "transparent",
			output_format,
			...(operation === "reference-image-edit" && {
				image_urls: ["https://media.example/source.png"],
			}),
		});
		const refused = validateBody(pinned("nano-banana-3"), body("jpeg"), reviewedRules, {
			model: "nano-banana-3",
			operation,
		});
		expect(refused).toContain("catalog: background transparent requires png output");
		expect(refused).toContain("API: background transparent requires png output");
		expect(
			validateBody(pinned("nano-banana-3"), body("png"), reviewedRules, {
				model: "nano-banana-3",
				operation,
			}),
		).toEqual([]);
	}
});

test("a catalog-only field fails against a closed REST input", () => {
	const fixed = pinned("gpt-image-2.6-fixed");
	expect(validateBody(fixed, { prompt, resolution: "1K" })).toContain(
		"API: input does not accept resolution",
	);
	expect(validateBody(fixed, { prompt })).toEqual([]);
});

// Fresh fixtures shaped like G6's closed-absent rows (T6 projects the real ones).
const closedAbsent = (
	fields: ImageQueueRow["fields"],
	extra: Partial<ImageQueueRow> = {},
): ImageQueueRow => ({
	...row("seedream-5.0-flash"),
	key: { ...row("seedream-5.0-flash").key, model: "fixture-g6" },
	count: null,
	fields,
	combinations: [],
	d4: { d4: "closed-absent", closedBy: "both" },
	...extra,
});
const sizes = ["auto", "1:1", "16:9"];
const sizeField = (
	custom?: ImageQueueRow["fields"][number]["custom"],
): ImageQueueRow["fields"][number] => ({
	wire: "size",
	kind: "enum",
	values: sizes,
	preselect: "1:1",
	...(custom && { custom }),
});

test("a size field carries its listed values and, once qualified, a custom range sent as canonical WxH", () => {
	const range = { multipleOf: 16, minSide: 768, maxPixels: 4_194_304 };
	const open = closedAbsent([sizeField(range)]);
	const custom = { ...createDerivedDraft(open), prompt, options: { size: "2048x1536" } };
	const valid = validateDerivedDraft(open, custom);
	expect(valid.ok).toBe(true);
	if (valid.ok)
		expect(buildPoyoDerivedTemplate(open, valid.draft).body.input).toEqual({
			prompt,
			size: "2048x1536",
		});
	expect(errors(open, { ...custom, options: { size: "2050x1536" } })).toEqual({
		size: "Use a listed size or a WIDTHxHEIGHT within this model's documented range.",
	});
	expect(errors(open, { ...custom, options: { size: "2048 X 1536" } })).toEqual({
		size: "Choose a listed size, or type WIDTHxHEIGHT as two whole numbers.",
	});
	// While the class is unqualified the row carries no range, and a custom size is refused.
	const held = closedAbsent([sizeField()]);
	expect(errors(held, { ...custom, model: "fixture-g6" })).toEqual({
		size: "Choose a size this model offers.",
	});
	expect(customClass({ custom: { range } })).toBe("custom size");
	expect(customClass({})).toBeNull();
});

test("each G6 combination is refused before Review and listed by refusedValues", () => {
	const target = closedAbsent(
		[
			sizeField({ minSide: 256, maxSide: 4096, multipleOf: 32 }),
			{ wire: "resolution", kind: "enum", values: ["1K", "2K", "4K"], preselect: "1K" },
			{ wire: "quality", kind: "enum", values: ["very_low", "low"], preselect: "low" },
			{ wire: "background", kind: "enum", values: ["auto", "transparent"], preselect: "auto" },
			{ wire: "output_format", kind: "enum", values: ["png", "jpeg", "webp"], preselect: "png" },
			{ wire: "output_compression", kind: "integer", min: 0, max: 100, optional: true },
			{ wire: "edit_precision", kind: "enum", values: ["regular", "high"], preselect: "regular" },
		],
		{
			combinations: [
				{ when: { size: "auto" }, refuses: { resolution: ["2K", "4K"] } },
				{ when: { background: "transparent" }, refuses: { output_format: ["jpeg"] } },
				{ when: { output_format: "png" }, refuses: { output_compression: [{ any: true }] } },
				{ when: { edit_precision: "high" }, refuses: { size: ["1:1", "16:9", { custom: true }] } },
				{
					when: { size: { custom: true, pixelsAbove: 4_194_304 } },
					refuses: { quality: ["very_low"] },
				},
			],
		},
	);
	const options = (change: Record<string, unknown>) => ({
		...createDerivedDraft(target),
		prompt,
		options: { ...createDerivedDraft(target).options, ...change },
	});
	expect(errors(target, options({ size: "auto", resolution: "2K" }))?.resolution).toBe(
		"This model does not offer 2K with a auto size.",
	);
	expect(
		errors(target, options({ background: "transparent", output_format: "jpeg" }))?.output_format,
	).toBe("This model does not offer jpeg with a transparent background.");
	expect(errors(target, options({ output_compression: 80 }))?.output_compression).toBe(
		"This model does not offer output compression with a png output format.",
	);
	expect(errors(target, options({ output_format: "webp", output_compression: 80 }))).toBeNull();
	expect(errors(target, options({ edit_precision: "high", size: "2048x2048" }))?.size).toBe(
		"This model does not offer 2048x2048 with a high edit precision.",
	);
	expect(errors(target, options({ edit_precision: "high", size: "auto" }))).toBeNull();
	expect(errors(target, options({ size: "2080x2048", quality: "very_low" }))?.quality).toBe(
		"This model does not offer very_low with a 2080x2048 size.",
	);
	expect(errors(target, options({ size: "2048x2048", quality: "very_low" }))).toBeNull();
	expect(
		refusedValues(target, { size: "2080x2048", output_format: "png", edit_precision: "high" }),
	).toEqual({
		quality: ["very_low"],
		output_compression: [{ any: true }],
		size: ["1:1", "16:9", { custom: true }],
	});
});

test("an empty optional enum or integer is left out of the body, and fixed values are always sent", () => {
	const target = closedAbsent(
		[
			{ wire: "background", kind: "enum", values: ["transparent", "opaque"], optional: true },
			{ wire: "output_compression", kind: "integer", min: 0, max: 100, optional: true },
			{ ...sizeField(), optional: true, preselect: undefined },
		],
		{ fixed: { enable_sequential: false } },
	);
	const start = createDerivedDraft(target);
	expect(start.options).toEqual({});
	const valid = validateDerivedDraft(target, { ...start, prompt });
	expect(valid.ok).toBe(true);
	if (!valid.ok) return;
	// A closed-absent row omits the D4 field; the fixed value is sent as the row records it.
	expect(buildPoyoDerivedTemplate(target, valid.draft).body.input).toEqual({
		prompt,
		enable_sequential: false,
	});
	const chosen = validateDerivedDraft(target, {
		...start,
		prompt,
		options: { background: "opaque", size: "16:9" },
	});
	expect(chosen.ok && buildPoyoDerivedTemplate(target, chosen.draft).body.input).toEqual({
		prompt,
		background: "opaque",
		size: "16:9",
		enable_sequential: false,
	});
});

test("picking a value a combination refuses beside a current choice resets that choice and says so", () => {
	const target = closedAbsent(
		[
			sizeField({ multipleOf: 16, maxPixels: 8_294_400 }),
			{ wire: "resolution", kind: "enum", values: ["1K", "2K", "4K"], preselect: "1K" },
			{ wire: "output_format", kind: "enum", values: ["png", "jpeg", "webp"], preselect: "png" },
			{ wire: "output_compression", kind: "integer", min: 0, max: 100, optional: true },
		],
		{
			combinations: [
				{ when: { size: "auto" }, refuses: { resolution: ["2K", "4K"] } },
				{ when: { size: { custom: true } }, refuses: { resolution: ["1K"] } },
				{ when: { output_format: "png" }, refuses: { output_compression: [{ any: true }] } },
			],
		},
	);
	// Poyo.ai's own page: with Resolution 2K, picking Size auto resets it to 1K.
	const auto = chooseOption(
		target,
		{ size: "1:1", resolution: "2K", output_format: "png" },
		"size",
		"auto",
	);
	expect(auto.options).toEqual({ size: "auto", resolution: "1K", output_format: "png" });
	expect(auto.changes.map(resetAnnouncement)).toEqual(["Resolution changed to 1K: auto uses 1K."]);
	// auto is never disabled by a resolution: picking 2K beside auto is refused by the draft, not
	// by resetting size.
	expect(refusedValues(target, { size: "1:1", resolution: "2K" })).toEqual({});
	// A valid custom size resets a prior 1K to the first tier it allows.
	const custom = chooseOption(target, { size: "1:1", resolution: "1K" }, "size", "2048x1536");
	expect(custom.options.resolution).toBe("2K");
	// An optional field a new choice refuses is left out.
	const png = chooseOption(
		target,
		{ output_format: "jpeg", output_compression: 80 },
		"output_format",
		"png",
	);
	expect(png.options).toEqual({ output_format: "png" });
	expect(png.changes.map(resetAnnouncement)).toEqual([
		"Output compression left out: this model does not offer it with a png output format.",
	]);
	expect(
		chooseOption(target, { size: "1:1", resolution: "1K" }, "resolution", "2K").changes,
	).toEqual([]);
});

test("a reset honours every combination that applies, and cascades to what it refuses in turn", () => {
	// gpt-image-2: 2048x1536 refuses 1K (custom size) and 4K (no 3840-pixel edge), so a prior 4K
	// moves to 2K, never to the 1K the other combination refuses.
	const gpt = chooseOption(
		row("gpt-image-2"),
		{ size: "16:9", resolution: "4K" },
		"size",
		"2048x1536",
	);
	expect(gpt.options).toMatchObject({ size: "2048x1536", resolution: "2K" });
	expect(gpt.changes.map(resetAnnouncement)).toEqual([
		"Resolution changed to 2K: 2048x1536 uses 2K.",
	]);
	// gpt-image-2.6-flare: transparent moves jpeg to png, and png in turn leaves out compression.
	const flare = chooseOption(
		row("gpt-image-2.6-flare"),
		{ background: "auto", output_format: "jpeg", output_compression: 80 },
		"background",
		"transparent",
	);
	expect(flare.options).toEqual({ background: "transparent", output_format: "png" });
	expect(flare.changes.map(resetAnnouncement)).toEqual([
		"Output format changed to png: transparent uses png.",
		"Output compression left out: this model does not offer it with a png output format.",
	]);
});

test("a choice that refuses every custom size resets one still being typed", () => {
	// ideogram-v4.6-edit: Edit precision high forces auto, so an empty or partial Custom size moves
	// to auto instead of staying on the disabled Custom option.
	for (const size of ["", "2048x"]) {
		const high = chooseOption(
			row("ideogram-v4.6-edit", "reference-image-edit"),
			{ size, edit_precision: "regular" },
			"edit_precision",
			"high",
		);
		expect(high.options).toMatchObject({ size: "auto", edit_precision: "high" });
	}
	// A narrowed custom refusal (above 4,194,304 px) leaves a partial size alone: it cannot be judged.
	expect(
		chooseOption(
			row("ideogram-v4.6-edit", "reference-image-edit"),
			{ size: "2048x" },
			"quality",
			"very_low",
		).options.size,
	).toBe("2048x");
});

test("Seedream 5.0 accepts one scalar web search choice and clears it independently", () => {
	const target = queueRowFor({
		provider: "toapis",
		model: "doubao-seedream-5-0",
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	});
	if (!target) throw new Error("Missing Seedream 5.0.");
	const wire = "metadata.tools";
	const field = target.fields.find((field) => field.wire === wire);
	expect(fieldLabel(wire)).toBe("web search");
	if (!field) throw new Error("Missing Web search.");
	expect(optionalHelp(field)).toContain("ToAPIs does not document the default.");
	const draft = createDerivedDraft(target, prompt);
	const base = { ...draft.options, "metadata.optimize_prompt_options": "standard" };
	const tool = { type: "web_search" };
	const options = chooseOption(target, base, wire, "web_search").options;
	expect(errors(target, { ...draft, options })).toBeNull();
	expect(chooseOption(target, options, wire, undefined).options).toStrictEqual(base);
	for (const value of [null, true, 1, "", "web", ["web_search"], tool, [tool]])
		expect(errors(target, { ...draft, options: { ...base, [wire]: value } })?.[wire]).toBeDefined();
	for (const alias of ["tools", "web_search", "metadata.web_search", "metadata.tools.type"])
		expect(
			errors(target, { ...draft, options: { ...base, [alias]: "web_search" } }),
		).not.toBeNull();
});

test("each optional field has its own help, and output_compression has no seed wording", () => {
	expect(optionalHelp({ wire: "seed", kind: "integer", optional: true })).toBe(
		"Leave it empty for a random seed.",
	);
	expect(
		optionalHelp({
			wire: "output_compression",
			kind: "integer",
			optional: true,
			omitted: "the upstream default compression applies",
		}),
	).toBe("Leave it empty for the model default: the upstream default compression applies.");
	expect(
		optionalHelp({ wire: "background", kind: "enum", values: ["opaque"], optional: true }),
	).toBe("Leave it empty for the model default.");
});

test.each([
	["gpt-image-2", "text-to-image"],
	["gpt-image-2-edit", "reference-image-edit"],
] as const)("%s: a custom size needs 2K, or 4K on a 3840-pixel edge (G6)", (model, operation) => {
	const target = row(model, operation);
	const references =
		operation === "text-to-image"
			? {}
			: { references: [{ kind: "url", url: "https://media.example.com/a.png" }] };
	const at = (size: string, resolution: string) =>
		errors(target, {
			...createDerivedDraft(target),
			prompt,
			...references,
			options: { ...createDerivedDraft(target).options, size, resolution },
		});
	expect(at("2048x1536", "2K")).toBeNull();
	const valid = validateDerivedDraft(target, {
		...createDerivedDraft(target),
		prompt,
		...references,
		options: { ...createDerivedDraft(target).options, size: "2048x1536", resolution: "2K" },
	});
	expect(valid.ok && buildPoyoDerivedTemplate(target, valid.draft).body.input).toMatchObject({
		size: "2048x1536",
		resolution: "2K",
	});
	expect(at("2048x1536", "1K")).toEqual({
		resolution: "This model does not offer 1K with a 2048x1536 size.",
	});
	expect(at("2048x1536", "4K")).toEqual({
		resolution: "This model does not offer 4K with a 2048x1536 size.",
	});
	expect(at("1:1", "4K")).toEqual({ resolution: "This model does not offer 4K with a 1:1 size." });
	// G13 offers 4K, so a 3840-pixel edge validates at 4K.
	expect(at("3840x2160", "4K")).toBeNull();
	// In the composer, a valid custom size resets a prior 1K to 2K.
	const reset = chooseOption(target, { size: "1:1", resolution: "1K" }, "size", "2048x1536");
	expect(reset.options.resolution).toBe("2K");
	expect(refusedValues(target, { size: "2048x1536", resolution: "2K" }).resolution).toEqual([
		"1K",
		"4K",
	]);
	expect(refusedValues(target, { size: "3840x2160", resolution: "2K" }).resolution).toEqual(["1K"]);
});

test("Ideogram's guides run on from the source image's position, and an empty list is never sent", () => {
	const v46 = row("ideogram-v4.6-edit", "reference-image-edit");
	const source = { kind: "url" as const, url: "https://media.example.com/source.png" };
	const guide = (index: number) => ({
		kind: "url" as const,
		url: `https://media.example.com/guide-${index}.png`,
	});
	const base = createDerivedDraft(v46, prompt);
	expect(base).toMatchObject({ references: [], guides: [] });
	// G6's draft and body, without guides, stay byte-identical.
	const g6 = { ...base, references: [source] };
	const { guides: _none, ...withoutGuides } = g6;
	const plain = validateDerivedDraft(v46, withoutGuides);
	const empty = validateDerivedDraft(v46, g6);
	if (!plain.ok || !empty.ok) throw new Error("Expected valid drafts.");
	expect(JSON.stringify(buildPoyoDerivedTemplate(v46, empty.draft))).toBe(
		JSON.stringify(buildPoyoDerivedTemplate(v46, plain.draft)),
	);
	expect(buildPoyoDerivedTemplate(v46, plain.draft).body.input).not.toHaveProperty(
		"reference_image_urls",
	);
	// A local source and guides 1 and 3 local: positions 1, 3 and 5.
	const mixed = validateDerivedDraft(v46, {
		...base,
		references: [{ kind: "file" }],
		guides: [guide(1), { kind: "file" }, guide(3), { kind: "file" }],
	});
	if (!mixed.ok) throw new Error(JSON.stringify(mixed.errors));
	const template = buildPoyoDerivedTemplate(v46, mixed.draft);
	expect(template.body.input.image_urls).toEqual([slotPlaceholder(1)]);
	expect(template.body.input.reference_image_urls).toEqual([
		guide(1).url,
		slotPlaceholder(3),
		guide(3).url,
		slotPlaceholder(5),
	]);
	const guideOnly = buildPoyoDerivedTemplate(v46, {
		...mixed.draft,
		references: [source],
		guides: [{ kind: "file" }],
	});
	expect(fillTemplate(guideOnly, {})).toBeNull();
	const filled = fillTemplate(template, {
		1: "https://files.poyo.ai/1.png",
		3: "https://files.poyo.ai/3.png",
		5: "https://files.poyo.ai/5.png",
	});
	expect(filled?.body.input.image_urls).toEqual(["https://files.poyo.ai/1.png"]);
	expect(filled?.body.input.reference_image_urls).toEqual([
		guide(1).url,
		"https://files.poyo.ai/3.png",
		guide(3).url,
		"https://files.poyo.ai/5.png",
	]);
	expect(fillTemplate(template, { 1: "https://files.poyo.ai/1.png" })).toBeNull();
	// Guides are offered only on a guide row; a fifth guide is refused.
	const kling = row("kling-o3-image-edit", "reference-image-edit");
	expect(
		errors(kling, {
			...createDerivedDraft(kling, prompt),
			references: [source],
			guides: [],
		}),
	).toEqual({ draft: "Choose an image model and its options again." });
	expect(
		errors(v46, { ...base, references: [source], guides: [1, 2, 3, 4, 5].map(guide) }),
	).toEqual({ guides: "Add at most 4 reference images." });
	// Every body with 0 and 4 guides validates against both pinned schemas.
	const bound = v46 as ImageQueueRow & { schemas?: never };
	const pinned = (schemas as unknown as { rows: Record<string, { catalog: string; rest: string }> })
		.rows[`${bound.key.model} ${bound.key.operation}`];
	const store = (schemas as unknown as { schemas: Record<string, Schema> }).schemas;
	const both: RowSchemas = {
		catalog: { schema: store[pinned.catalog], sha256: pinned.catalog },
		rest: { schema: store[pinned.rest], sha256: pinned.rest },
	};
	for (const count of [0, 4]) {
		const valid = validateDerivedDraft(v46, {
			...base,
			references: [source],
			guides: Array.from({ length: count }, (_, i) => guide(i + 1)),
		});
		if (!valid.ok) throw new Error(JSON.stringify(valid.errors));
		expect(
			validateBody(both, buildPoyoDerivedTemplate(v46, valid.draft).body.input, reviewedRules),
		).toEqual([]);
	}
});

test("one duplicate rule runs across both roles, and more than 10 files across them name the limit", () => {
	const v46 = row("ideogram-v4.6-edit", "reference-image-edit");
	const source = { kind: "url" as const, url: "https://media.example.com/source.png" };
	const base = { ...createDerivedDraft(v46, prompt), references: [source] };
	expect(errors(v46, { ...base, guides: [source] })).toEqual({
		guides: "Reference image 1 repeats the source image.",
	});
	expect(
		errors(v46, {
			...base,
			guides: [
				{ kind: "url", url: "https://media.example.com/a.png" },
				{ kind: "url", url: "https://media.example.com/a.png" },
			],
		}),
	).toEqual({ guides: "Reference image 2 repeats reference image 1." });
});

test("on a guide row the add, invalid-URL and repeat messages name each role", () => {
	const v46 = row("ideogram-v4.6-edit", "reference-image-edit");
	const base = createDerivedDraft(v46, prompt);
	const bad = { kind: "url", url: "http://localhost/a.png" };
	const good = { kind: "url", url: "https://media.example.com/a.png" };
	expect(errors(v46, base)).toEqual({ references: "Add the source image." });
	expect(errors(v46, { ...base, references: [bad] })).toEqual({
		references: "Source image. Enter a public HTTP or HTTPS URL without a username or password.",
	});
	expect(errors(v46, { ...base, references: [good], guides: [bad] })).toEqual({
		guides: "Reference image 1. Enter a public HTTP or HTTPS URL without a username or password.",
	});
	expect(errors(v46, { ...base, references: [{ kind: "file" }], guides: [good, good] })).toEqual({
		guides: "Reference image 2 repeats reference image 1.",
	});
	// A row without guides keeps its words.
	const kling = row("kling-o3-image-edit", "reference-image-edit");
	const plain = createDerivedDraft(kling, prompt);
	expect(errors(kling, plain)).toEqual({ references: "Add 1–10 reference images." });
	expect(errors(kling, { ...plain, references: [good, bad] })).toEqual({
		references:
			"Reference image 2. Enter a public HTTP or HTTPS URL without a username or password.",
	});
});

test("G16: a new draft starts on the largest verifiable tier, a link edit included", () => {
	const link = [{ kind: "url", url: "https://media.example.com/a.png" }];
	// gpt-image-2-edit with a link reference: 4K at 16:9, since auto refuses 4K (decision 4e).
	const gpt = row("gpt-image-2-edit", "reference-image-edit");
	const edit = { ...createDerivedDraft(gpt, prompt), references: link };
	expect(edit.options).toMatchObject({ resolution: "4K", size: "16:9" });
	expect(validateDerivedDraft(gpt, edit).ok).toBe(true);
	for (const operation of ["text-to-image", "reference-image-edit"] as const)
		expect(createDerivedDraft(row("kling-4.0-image", operation)).options).toEqual({
			resolution: "8K",
			size: "1:1",
			n: 1,
		});
	expect(createDerivedDraft(row("seedream-4.5-edit", "reference-image-edit")).options.size).toBe(
		"4K",
	);
	expect(
		createDerivedDraft(row("seedream-5.0-lite-edit", "reference-image-edit")).options.size,
	).toBe("3K");
});

test("G16: a refused tier moves to the nearest allowed tier, ties going up", () => {
	const gpt = row("gpt-image-2");
	const start = createDerivedDraft(gpt).options;
	expect(start).toMatchObject({ resolution: "4K", size: "16:9" });
	// 1:1 refuses 4K: the nearest allowed tier is 2K, not the first allowed, 1K.
	const square = chooseOption(gpt, start, "size", "1:1");
	expect(square.options.resolution).toBe("2K");
	expect(square.changes.map(resetAnnouncement)).toEqual(["Resolution changed to 2K: 1:1 uses 2K."]);
	// auto allows only 1K.
	expect(chooseOption(gpt, start, "size", "auto").options.resolution).toBe("1K");
	// A custom size refuses 1K; its 3840-pixel edge allows 2K and 4K, and 2K is nearer.
	const lowered = { ...start, resolution: "1K", size: "1:1" };
	expect(chooseOption(gpt, lowered, "size", "3840x2160").options.resolution).toBe("2K");
	// Two allowed tiers at the same distance: the larger wins.
	const tie: ImageQueueRow = {
		...gpt,
		fields: [
			{ wire: "resolution", kind: "enum", values: ["1K", "2K", "4K"], preselect: "2K" },
			{ wire: "size", kind: "enum", values: ["1:1", "16:9"], preselect: "1:1" },
		],
		combinations: [{ when: { size: "16:9" }, refuses: { resolution: ["2K"] } }],
	};
	expect(
		chooseOption(tie, { resolution: "2K", size: "1:1" }, "size", "16:9").options.resolution,
	).toBe("4K");
	// An unranked current value keeps the first allowed value.
	const mixed: ImageQueueRow = {
		...gpt,
		fields: [
			{ wire: "size", kind: "enum", values: ["2K", "4K", "1:1", "16:9"], preselect: "16:9" },
			{ wire: "quality", kind: "enum", values: ["low", "high"], preselect: "low" },
		],
		combinations: [{ when: { quality: "high" }, refuses: { size: ["16:9"] } }],
	};
	expect(
		chooseOption(mixed, { size: "16:9", quality: "low" }, "quality", "high").options.size,
	).toBe("2K");
});

test("G16: fields that are not tiers keep their first allowed value", () => {
	// MAI's transparent background moves jpeg to png, the first allowed format.
	const mai = row("mai-image-2.7");
	const transparent = chooseOption(
		mai,
		{ ...createDerivedDraft(mai).options, output_format: "jpeg" },
		"background",
		"transparent",
	);
	expect(transparent.options.output_format).toBe("png");
	// A custom size on flux-3-klein still selects the tier its long edge names.
	const klein = row("flux-3-klein");
	expect(
		chooseOption(klein, createDerivedDraft(klein).options, "size", "1024x768").options.resolution,
	).toBe("1K");
});
