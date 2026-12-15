import { expect, test } from "bun:test";
import {
	chooseOption,
	createDerivedDraft,
	validateDerivedDraft,
} from "../../../shared/image-studio/derived";
import { fillTemplate } from "../../../shared/image-studio/derived-request";
import { buildPoyoDerivedTemplate } from "../../../shared/image-studio/poyo-derived";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { validateBody } from "../../../shared/media-catalog/schema";
import { reviewedRules } from "../../providers/poyo/catalog/rules";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import {
	wanPrompt,
	wanRows,
	wanSizes,
	wanSource,
} from "../../providers/poyo/wan-image-sets.fixture";
import { validDerivedBody } from "./derived";

const invalid = [
	"",
	"auto",
	"1:1",
	"1280x720",
	" 512x512",
	"512x512 ",
	"512X512",
	"512×512",
	512,
	null,
	true,
	["512x512"],
	{ width: 512, height: 512 },
	{ width: 1280, height: 720 },
];

test.each(wanRows)(
	"$label requires a listed size in the draft and serialized request",
	({ key }) => {
		const row = queueRowFor(key);
		const schemas = queueSchemas(key);
		if (!row || !schemas?.rest) throw new Error(key.model);
		const start = createDerivedDraft(row, wanPrompt);
		const draft = row.references ? { ...start, references: [{ kind: "file" as const }] } : start;
		const template = buildPoyoDerivedTemplate(row, draft);
		const filled = row.references ? fillTemplate(template, { 1: wanSource }) : template;
		if (!filled) throw new Error("Missing filled request");
		expect(validateDerivedDraft(row, { ...draft, options: { n: 1 } }).ok).toBe(false);
		for (const size of invalid) {
			expect(validateDerivedDraft(row, { ...draft, options: { ...draft.options, size } }).ok).toBe(
				false,
			);
		}
		for (const request of row.references ? [template, filled] : [template]) {
			const { body } = request;
			const { size: _size, ...rest } = body.input;
			expect(validDerivedBody(key, schemas, request)).toBe(true);
			expect(validDerivedBody(key, schemas, { ...request, body: { ...body, input: rest } })).toBe(
				false,
			);
			for (const size of invalid) {
				const input = { ...rest, size };
				const errors = validateBody(schemas, input, reviewedRules, key);
				expect(errors.some((e) => e.startsWith("catalog: size"))).toBe(true);
				expect(errors.some((e) => e.startsWith("API: size"))).toBe(true);
				expect(validDerivedBody(key, schemas, { ...request, body: { ...body, input } })).toBe(
					false,
				);
			}
		}
		// The same input schema routes by image_urls. A changed operation must not accept the body.
		const operation = row.references ? "text-to-image" : "reference-image-edit";
		expect(validDerivedBody({ ...key, operation }, schemas, filled)).toBe(false);
		const sibling = key.model === "wan-2.7-image" ? "wan-2.7-image-pro" : "wan-2.7-image";
		expect(
			validateBody(schemas, filled.body.input, reviewedRules, { ...key, model: sibling }),
		).not.toEqual([]);
		expect(
			validateBody(schemas, filled.body.input, reviewedRules, {
				...key,
				operation: "sequential-image-set",
			}),
		).not.toEqual([]);
		for (const source of ["catalog", "rest"] as const) {
			const changed = { ...schemas, [source]: { ...schemas[source], sha256: "drift" } };
			expect(validDerivedBody(key, changed, filled)).toBe(false);
		}
		expect(validDerivedBody(key, { ...schemas, rest: null }, filled)).toBe(false);
	},
);

test.each(wanRows)("$label starts square and sends every choice verbatim", ({ key }) => {
	const row = queueRowFor(key);
	if (!row) throw new Error(key.model);
	const start = createDerivedDraft(row, wanPrompt);
	expect(start.options).toEqual({ size: "1024x1024", n: 1 });

	expect(row.fields.find((field) => field.wire === "size")?.values).toEqual(wanSizes);
	for (const size of wanSizes) {
		const { options } = chooseOption(row, start.options, "size", size);
		const draft = {
			...start,
			options,
			...(row.references && { references: [{ kind: "url" as const, url: wanSource }] }),
		};
		expect(validateDerivedDraft(row, draft).ok).toBe(true);
		expect(buildPoyoDerivedTemplate(row, draft).body.input.size).toBe(size);
	}
});
