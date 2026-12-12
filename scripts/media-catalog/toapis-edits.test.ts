import { expect, test } from "bun:test";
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
		text.map(({ key }) => key.model).filter((model) => model !== held),
	);
	expect(text.find(({ key }) => key.model === held)?.heldEdit).toContain(
		"several images even for one reference",
	);
	expect(toapisPickerRows().find(({ model }) => model === held)).toMatchObject({
		operations: expect.arrayContaining(["reference-image-edit"]),
		queue: ["text-to-image"],
	});
	for (const { references } of edits) {
		if (!references || references.documentedMax === null)
			throw new Error("An admitted ToAPIs edit must document its reference cap.");
		expect(references.min).toBe(1);
		expect(references.localMax).toBe(references.documentedMax);
	}
	const h3 = edits.find(({ key }) => key.model === "minimax-h3-image");
	expect(h3?.references).toMatchObject({ max: 16, localMax: 16, order: { caveat: true } });
	const kling = edits.find(({ key }) => key.model === "kling-image-4.0");
	expect(kling?.references).toMatchObject({
		max: 10,
		order: { promised: true },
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
