import { expect, test } from "bun:test";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft, validateDerivedDraft } from "../../../shared/image-studio/derived";
import { buildPoyoDerivedTemplate } from "../../../shared/image-studio/poyo-derived";
import {
	queueRevision,
	queueRevisionDate,
	queueRowFor,
} from "../../../shared/media-catalog/image-queue";
import { validateBody } from "../../../shared/media-catalog/schema";
import { reviewedRules } from "../../providers/poyo/catalog/rules";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import { imagePrefill } from "../prompts/image-prefill";
import { fieldSnapshot } from "../prompts/snapshot";
import { parseDerivedRequest } from "./derived";

const palette = [
	{ r: 0, g: 255, b: 160 },
	{ r: 255, g: 0, b: 1 },
	{ r: 0, g: 255, b: 160 },
];
const choices = { colors: "  #00FFA0 ,#ff0001, #00ffA0 ", background_color: " #Ab01FF " };
const options = { size: "1:1", colors: "#00ffa0,#ff0001,#00ffa0", background_color: "#ab01ff" };
const base = { prompt: "Dawn", size: "1:1" };
const wire = { ...base, colors: palette, background_color: { r: 171, g: 1, b: 255 } };
const ids = ["recraft-v4.1", "recraft-v4.1-flash", "recraft-v4.1-pro"];

test.each(ids)("%s signs both preferred colors and restores a canonical scalar draft", (model) => {
	const key = {
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "text-to-image",
	} as const;
	const row = queueRowFor(key);
	if (!row) throw new Error(model);
	const blank = createDerivedDraft(row, base.prompt);
	const draft = { ...blank, options: { ...blank.options, ...choices } };
	const checked = validateDerivedDraft(row, draft);
	expect(checked).toEqual({ ok: true, draft: { ...blank, options } });
	if (!checked.ok) throw new Error(model);
	expect(buildPoyoDerivedTemplate(row, checked.draft).body).toEqual({ model, input: wire });
	expect(buildPoyoDerivedTemplate(row, blank).body.input).toEqual(base);
	const terms = { draft, operationKey: key, count: 1, retryLimit: 0, acceptUnknown: false };
	expect(parseDerivedRequest(terms)?.draft.options).toEqual(options);
	// Clearing either control omits it from both the claim and the provider body.
	for (const [selection, kept, input] of [
		[{ colors: " ", background_color: "" }, {}, base],
		[
			{ ...choices, background_color: " " },
			{ colors: options.colors },
			{ ...base, colors: palette },
		],
		[
			{ ...choices, colors: "" },
			{ background_color: options.background_color },
			{ ...base, background_color: wire.background_color },
		],
	] as const) {
		const parsed = parseDerivedRequest({
			...terms,
			draft: { ...blank, options: { ...blank.options, ...selection } },
		});
		expect(parsed?.draft.options).toStrictEqual({ ...blank.options, ...kept });
		expect(parsed?.request?.body).toStrictEqual({ model, input });
	}
	const saved = fieldSnapshot(
		"image",
		key,
		{ model, input: wire },
		checked.draft.options,
		row.fields,
	);
	expect(saved.draft).toMatchObject({ options, text: {} });
	expect(imagePrefill(saved.draft, base.prompt, "poyo")).toMatchObject({
		composer: { request: checked.draft },
		message: "",
	});
	const wording = derivedWording(row, options);
	expect(wording.samePath).toContain(queueRevisionDate);
	expect(wording.samePath).toContain(queueRevision.slice(0, 7));
	expect(wording.samePath).toContain("recraft-v4.1");
	expect(wording.samePath).toContain("offline");
	if (model !== ids[0]) expect(wording.samePath).toContain("not tested individually");
	expect(derivedWording(row).colorNote).toBeUndefined();
	for (const selected of [
		options,
		{ colors: options.colors },
		{ background_color: options.background_color },
	])
		expect(derivedWording(row, selected).colorNote).toContain("preferences");
});

test("Recraft validates each palette entry and one background color", () => {
	const row = queueRowFor({
		provider: "poyo",
		model: ids[0],
		route: "POST /api/generate/submit",
		operation: "text-to-image",
	});
	if (!row) throw new Error(ids[0]);
	const blank = createDerivedDraft(row, base.prompt);
	const validate = (selection: Record<string, unknown>) =>
		validateDerivedDraft(row, { ...blank, options: { ...blank.options, ...selection } });
	expect(validate({ colors: " ", background_color: "" })).toEqual({ ok: true, draft: blank });
	expect(validate({ colors: Array(10).fill("#123456").join(",") }).ok).toBe(true);
	for (const [colors, position] of [
		["#012345, ", 2],
		["#012345,,#123456", 2],
		["#abcdef,#abcdef,#12345Ｇ", 3],
		["#12345678", 1],
		["#abc", 1],
		["112233", 1],
		[Array(11).fill("#abcdef").join(","), 11],
	] as const)
		expect(validate({ colors })).toMatchObject({
			ok: false,
			errors: { colors: expect.stringContaining(String(position)) },
		});
	for (const background_color of [false, null, {}, 1, "#112233,#abcdef", "#00000h"])
		expect(validate({ background_color }).ok).toBe(false);
	for (const colors of [false, 3, null, {}, palette]) expect(validate({ colors }).ok).toBe(false);
});

test.each(ids)(
	"%s validates closed RGB and nullable declarations at the two exact pins",
	(model) => {
		const key = {
			provider: "poyo",
			model,
			route: "POST /api/generate/submit",
			operation: "text-to-image",
		} as const;
		const schemas = queueSchemas(key);
		if (!schemas?.rest) throw new Error(model);
		const valid = (change: Record<string, unknown>) =>
			validateBody(schemas, { ...base, ...change }, reviewedRules, key);
		for (const value of [
			base,
			wire,
			{ colors: [], background_color: null },
			{ colors: Array(10).fill(palette[0]) },
		])
			expect(valid(value)).toEqual([]);
		for (const invalid of [
			{ r: 0, g: 1 },
			{ ...palette[0], x: 0 },
			...[-1, 256, 1.2, "1", null, true].map((r) => ({ ...palette[0], r })),
			[],
			"#ff0000",
			5,
		]) {
			expect(valid({ colors: [invalid] })).not.toEqual([]);
			expect(valid({ background_color: invalid })).not.toEqual([]);
		}
		for (const colors of [null, {}, [null], Array(11).fill(palette[0])])
			expect(valid({ colors })).not.toEqual([]);
		for (const target of [
			{ ...key, model: "recraft-v4.1-vector" },
			{ ...key, operation: "text-to-svg" },
		])
			expect(validateBody(schemas, wire, reviewedRules, target)).not.toEqual([]);
		for (const source of ["catalog", "rest"] as const) {
			const changed = { ...schemas, [source]: { ...schemas[source], sha256: "drift" } };
			expect(validateBody(changed, wire, reviewedRules, key)).not.toEqual([]);
		}
	},
);
