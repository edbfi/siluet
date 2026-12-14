import { expect, test } from "bun:test";
import { queueRows } from "./image-queue";
import { imageChoiceRowFor } from "./image-queue-row";

const model = "minimax-h3-image";
const rows = queueRows.filter((row) => row.key.model === model);

test("the same image ID on two providers keeps each projected operation and route", () => {
	expect(rows).toHaveLength(4);
	for (const { key } of rows) {
		const choice = imageChoiceRowFor(queueRows, key.provider, model, key.operation);
		expect(choice?.key).toBe(key);
	}
});

test("only a missing preference can fall back to another offered image operation", () => {
	const edit = "reference-image-edit";
	const text = "text-to-image";
	const choices = [
		...rows,
		...rows.filter(({ key }) => key.provider === "poyo" && key.operation === text),
	];
	expect(imageChoiceRowFor(rows, "poyo", "missing", text)).toBeUndefined();
	expect(imageChoiceRowFor(rows, "poyo", model, "image-background-removal")).toBeUndefined();
	expect(
		imageChoiceRowFor(rows, "poyo", model, "image-background-removal", edit)?.key.operation,
	).toBe(edit);
	expect(imageChoiceRowFor(choices, "poyo", model, text, edit)).toBeUndefined();
});
