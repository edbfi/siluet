import { expect, test } from "bun:test";
import { geminiNanoBanana3OfficialPage } from "../../src/lib/shared/media-catalog/toapis/gemini-nano-banana-3-official";
import { toapisPickerRows, toapisQueueRows } from "./toapis-derive";

test("the picker exposes exactly the operations the queue projection implements", () => {
	for (const { key } of toapisQueueRows())
		expect(toapisPickerRows().find((row) => row.model === key.model)?.queue).toContain(
			key.operation,
		);
});

test("only single-delivery edits expose their page's local and public limits", () => {
	const rows = toapisQueueRows();
	const text = rows.filter(({ key }) => key.operation === "text-to-image");
	const edits = rows.filter(({ key }) => key.operation === "reference-image-edit");
	const held = "gemini-nano-banana-3-official";
	expect(edits.map(({ key }) => key.model)).toEqual(
		text.filter((row) => !row.heldEdit).map(({ key }) => key.model),
	);
	expect(rows.some(({ key }) => key.model === held)).toBe(false);
	const official = toapisPickerRows().find(({ model }) => model === held);
	expect(official?.operations).toEqual(
		expect.arrayContaining(["text-to-image", "reference-image-edit"]),
	);
	expect(official?.queue).toBeUndefined();
	expect(official?.reason).toContain("api.toapis.com");
	for (const { key, references } of edits) {
		if (!references || references.documentedMax === null)
			throw new Error("An admitted ToAPIs edit must document its reference cap.");
		expect(references.min).toBe(1);
		expect(references.localMax).toBe(references.max);
		// Only Muse Image 2 documents more than Siluet has qualified.
		expect(references.documentedMax).toBe(key.model === "muse-image-2" ? 20 : references.max);
	}
	const h3 = edits.find(({ key }) => key.model === "minimax-h3-image");
	expect(h3?.references).toMatchObject({ max: 16, localMax: 16, order: { caveat: true } });
	const muse = edits.find(({ key }) => key.model === "muse-image-2");
	expect(muse?.references).toMatchObject({
		max: 10,
		localMax: 10,
		documentedMax: 20,
		order: { promised: true },
		hint: { template: "@Image{n}", first: 1 },
	});
	const kling = edits.find(({ key }) => key.model === "kling-image-4.0");
	expect(kling?.references).toMatchObject({
		max: 10,
		order: { promised: true },
		hint: { template: "@image_{n}", first: 1 },
		file: { minSide: 300, maxAspect: 2.5 },
		prompt: { from: 8, maxCodePoints: 4200 },
	});
	expect(kling?.fields.find(({ wire }) => wire === "resolution")?.values).not.toContain("8K");
	const qwen = edits.find(({ key }) => key.model === "qwen-image-3.0");
	expect(qwen?.references).toMatchObject({ max: 3, file: { maxBytes: 10000000 } });
	expect(qwen?.fields.find(({ wire }) => wire === "metadata.prompt_extend_mode")?.values).toEqual([
		"direct",
	]);
	const gpt = edits.find(({ key }) => key.model === "gpt-image-2.6-flare");
	expect(gpt?.fields.find(({ wire }) => wire === "size")?.follows).toBe("auto");
});

test("even with current origin evidence, Official edits still need a single delivery", () => {
	const rows = toapisQueueRows([
		{
			...geminiNanoBanana3OfficialPage,
			origin: { line: 5, quote: "**API:** POST https://api.toapis.com/v1/images/generations" },
		},
	]);
	expect(rows.map(({ key }) => key.operation)).toEqual(["text-to-image"]);
	expect(rows[0].heldEdit).toContain("several images even for one reference");
});
