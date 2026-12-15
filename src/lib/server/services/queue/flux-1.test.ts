import { expect, test } from "bun:test";
import { createDerivedDraft, validateDerivedDraft } from "../../../shared/image-studio/derived";
import { fillTemplate } from "../../../shared/image-studio/derived-request";
import { buildPoyoDerivedTemplate } from "../../../shared/image-studio/poyo-derived";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { validateBody } from "../../../shared/media-catalog/schema";
import { reviewedRules } from "../../providers/poyo/catalog/rules";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import { validDerivedBody } from "./derived";

const prompt = "A gold paper crane";
const route = "POST /api/generate/submit";
const invalid = [
	"1:1 hd",
	"1:1HD",
	"1:1 HD ",
	" 1:1",
	"3:2",
	"1024x1536",
	"",
	1,
	true,
	null,
	["4:3"],
];

test.each(["flux-dev", "flux-schnell"])(
	"%s refuses unlisted sizes and stale schema evidence",
	(model) => {
		const key = { provider: "poyo", model, route, operation: "text-to-image" } as const;
		const row = queueRowFor(key);
		const schemas = queueSchemas(key);
		if (!row || !schemas?.rest) throw new Error(model);
		const draft = createDerivedDraft(row, prompt);
		const { input } = buildPoyoDerivedTemplate(row, draft).body;
		for (const size of invalid) {
			expect(validateDerivedDraft(row, { ...draft, options: { ...draft.options, size } }).ok).toBe(
				false,
			);
			const errors = validateBody(schemas, { ...input, size }, reviewedRules, key);
			expect(errors.some((e) => e.startsWith("catalog: size"))).toBe(true);
			expect(errors.some((e) => e.startsWith("API: size"))).toBe(true);
		}
		for (const source of ["catalog", "rest"] as const) {
			const changed = { ...schemas, [source]: { ...schemas[source], sha256: "drift" } };
			expect(validateBody(changed, input, reviewedRules, key)).not.toEqual([]);
		}
	},
);

test("Dev edits exclude size from the draft, URL request, upload template and filled body", () => {
	const key = {
		provider: "poyo",
		model: "flux-dev",
		route,
		operation: "reference-image-edit",
	} as const;
	const row = queueRowFor(key);
	const schemas = queueSchemas(key);
	if (!row || !schemas?.rest) throw new Error(key.model);
	const draft = createDerivedDraft(row, prompt);
	const url = "https://images.example.org/crane.png";
	const linked = { ...draft, references: [{ kind: "url" as const, url }] };
	const file = { ...draft, references: [{ kind: "file" as const }] };
	const link = buildPoyoDerivedTemplate(row, linked);
	const template = buildPoyoDerivedTemplate(row, file);
	const filled = fillTemplate(template, { 1: url });
	expect(filled).toEqual(link);
	for (const edit of [linked, file]) {
		expect(validateDerivedDraft(row, edit).ok).toBe(true);
		expect(edit.options).toEqual({ output_format: "png" });
		for (const size of ["1:1", "1:1 HD", ...invalid])
			expect(validateDerivedDraft(row, { ...edit, options: { ...edit.options, size } }).ok).toBe(
				false,
			);
	}
	for (const request of [template, filled]) {
		if (!request) throw new Error("Missing edit request");
		const { input } = request.body;
		expect(input).not.toHaveProperty("size");
		expect(validDerivedBody(key, schemas, request)).toBe(true);
		for (const size of ["1:1", "1:1 HD", ...invalid]) {
			const body = { ...request.body, input: { ...input, size } };
			expect(validDerivedBody(key, schemas, { ...request, body })).toBe(false);
		}
	}
});
