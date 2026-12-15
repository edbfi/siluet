import { expect, test } from "bun:test";
import { poyoQueueRows } from "../media-catalog/image-queue";
import { createDerivedDraft, validateDerivedDraft } from "./derived";
import { slotPlaceholder } from "./file-edit";
import { buildPoyoDerivedTemplate } from "./poyo-derived";

const codes = ["en", "zh", "ja", "ko", "fr", "de", "es", "pt", "ru"];
const model = "poyo-ai/image-translator";
const url = "https://images.example.com/poster.png";
const references = [{ kind: "url" as const, url }];

function translator() {
	const row = poyoQueueRows.find((row) => row.key.model === model);
	if (!row) throw new Error("Missing translator");
	return row;
}

test("translation requires a chosen target, omits automatic source and never inherits a prompt", () => {
	const row = translator();
	const draft = { ...createDerivedDraft(row, "other model"), references };
	expect(row.fields.map(({ wire, values }) => [wire, values])).toEqual([
		["source_language", ["auto", ...codes]],
		["target_language", codes],
	]);
	expect(draft.prompt).toBe("");
	expect(draft.options).toEqual({ source_language: "auto" });
	expect(validateDerivedDraft(row, draft).ok).toBe(false);
	for (const target_language of codes)
		for (const source_language of ["auto", ...codes]) {
			const chosen = { ...draft, options: { source_language, target_language } };
			expect(validateDerivedDraft(row, chosen).ok).toBe(true);
			expect(buildPoyoDerivedTemplate(row, chosen).body).toEqual({
				model,
				input: {
					image_urls: [url],
					target_language,
					...(source_language === "auto" ? {} : { source_language }),
				},
			});
		}
});

test("translation refuses hidden fields, invalid languages and other source counts", () => {
	const row = translator();
	const options = { target_language: "ja", source_language: "fr" };
	const draft = { ...createDerivedDraft(row), references, options };
	for (const change of [
		{ target_language: "auto" },
		{ target_language: "ZH" },
		{ source_language: "zh-CN" },
		{ source_language: " JA" },
		{ protect_text: 1 },
		{ translate_on_image: 0 },
		{ synthesis_on_image: 1 },
		{ n: 1 },
		{ prompt: "x" },
		{ callback_url: url },
	])
		expect(validateDerivedDraft(row, { ...draft, options: { ...options, ...change } }).ok).toBe(
			false,
		);
	for (const change of [
		{ prompt: "x" },
		{ prompt: " " },
		{ references: [{ kind: "url", url: "file" }] },
		{ references: [{ kind: "url", url: slotPlaceholder(1) }] },
		{ references: [{ kind: "file", url }] },
		{ references: [] },
		{ references: [...references, { kind: "file" }] },
		{ references: [{ kind: "url", url: { file_url: url } }] },
	])
		expect(validateDerivedDraft(row, { ...draft, ...change }).ok).toBe(false);
});
