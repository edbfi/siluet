import { expect, test } from "bun:test";
import catalog from "../../../../scripts/media-catalog/sources/poyo-ec73207.json";
import openapi from "../../../../scripts/media-catalog/sources/poyo-openapi-2026-11-26.json";
import schemas from "../../server/providers/poyo/queue-schemas.json";
import { canonicalJson } from "../media-catalog/canonical";
import projection from "../media-catalog/poyo-queue.json";
import type { QueueRow } from "../media-catalog/queue-row";
import { reviewedRules } from "../media-catalog/rules";
import { type RowSchemas, type Schema, validateBody } from "../media-catalog/schema";
import {
	buildDerivedRequest,
	buildDerivedTemplate,
	createDerivedDraft,
	type DerivedDraft,
	fillTemplate,
	validateDerivedDraft,
} from "./derived";
import { slotPlaceholder } from "./file-edit";
import { createImageReview } from "./review";

const rows = projection.rows as unknown as QueueRow[];
/** A queue row by its full key, never by projection order. */
const row = (model: string, operation: QueueRow["key"]["operation"] = "text-to-image") => {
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
const errors = (target: QueueRow, value: unknown) => {
	const result = validateDerivedDraft(target, value);
	return result.ok ? null : result.errors;
};

// A fresh fixture shaped like qwen-image-2.1's row, which queues once booleans and integers
// qualify: a combination rule, a boolean and an optional unbounded seed.
const qwen: QueueRow = {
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
const edit = (base: QueueRow, model: string, max: number): QueueRow => ({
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
const editDraft = (target: QueueRow, references: unknown, change: object = {}) => ({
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
	expect(buildDerivedRequest(wanEdit, valid.draft).body.input).toEqual({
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
	expect(() => buildDerivedRequest(kleinEdit, mixed.draft)).toThrow("upload");
	const template = buildDerivedTemplate(kleinEdit, mixed.draft);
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

const bria: QueueRow = {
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
	formats: null,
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
	const request = buildDerivedRequest(bria, empty.draft);
	expect(request.body.input).toEqual({
		image_urls: ["https://media.example.com/0.png"],
		enable_safety_checker: false,
	});
	// A closed-absent row omits the D4 field.
	const closed = { ...bria, d4: { d4: "closed-absent", closedBy: "api" } } as QueueRow;
	expect(buildDerivedRequest(closed, empty.draft).body.input).toEqual({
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
		options: { size: "1:1" },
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
	expect(errors(row("kling-o3-image"), { ...ok, options: { ...ok.options, n: 2 } })).toEqual({
		options: "Use only this model's options.",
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
	expect(buildDerivedRequest(qwen, validated.draft).body.input).not.toHaveProperty("seed");
	const seeded = validateDerivedDraft(qwen, { ...base, options: { ...base.options, seed: 42 } });
	if (!seeded.ok) throw new Error("Expected a valid draft.");
	expect(buildDerivedRequest(qwen, seeded.draft).body.input).toMatchObject({ seed: 42 });
});

test("n: 1 is sent only where the row has a count field, and the D4 field always as false", () => {
	const valid = (target: QueueRow, value: DerivedDraft) => {
		const result = validateDerivedDraft(target, value);
		if (!result.ok) throw new Error(JSON.stringify(result.errors));
		return buildDerivedRequest(target, result.draft);
	};
	const flux = valid(row("flux-dev"), draft("flux-dev"));
	expect(flux).toEqual({
		method: "POST",
		url: "https://api.poyo.ai/api/generate/submit",
		body: {
			model: "flux-dev",
			input: { prompt, output_format: "png", n: 1, enable_safety_checker: false },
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

test("a refused combination and a custom flux-3-klein size are refused before Review", () => {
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
			options: { ...klein.options, size: "1536x1024", resolution: "2K" },
		}),
	).toEqual({ size: "Choose a size this model offers." });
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
function startingBodies(target: QueueRow) {
	const counts = target.references ? [target.references.min, target.references.max] : [undefined];
	return counts.map((count) => {
		const value = {
			...createDerivedDraft(target),
			prompt,
			...(count !== undefined && { references: urls(count) }),
		};
		const result = validateDerivedDraft(target, value);
		if (!result.ok) throw new Error(`${target.key.model}: ${JSON.stringify(result.errors)}`);
		return buildDerivedRequest(target, result.draft).body.input;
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

test("a catalog-only field fails against a closed REST input", () => {
	const fixed = pinned("gpt-image-2.6-fixed");
	expect(validateBody(fixed, { prompt, resolution: "1K" })).toContain(
		"API: input does not accept resolution",
	);
	expect(validateBody(fixed, { prompt })).toEqual([]);
});
