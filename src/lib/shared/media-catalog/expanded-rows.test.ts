// Expanded rows share their table entries by reference, so no helper may write to a row. Each
// test expands a fresh parse of a projection, deep-freezes it (frozen objects throw on a write in
// strict mode) and runs the helpers the composers and Review run over every row. Fresh rows keep
// the freeze out of the reader modules' rows, which other tests in the same run read.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
	chooseVideoOption,
	createDerivedVideoDraft,
	rowPromptLimit,
	validateDerivedVideoDraft,
} from "../video-studio/derived-video";
import { expandRows, type Tabulated } from "./projection-tables";
import { type VideoComposerRow, videoQueueRows } from "./video-queue";

function deepFreeze<Value>(value: Value): Value {
	if (value && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const item of Object.values(value)) deepFreeze(item);
	}
	return value;
}

/** A projection's rows, expanded from a fresh parse of its file and deep-frozen. */
const frozenRows = <Row>(file: string) =>
	deepFreeze(
		expandRows<Row>(JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")) as Tabulated),
	);

test("the video composer's helpers never write to a row", () => {
	const rows = frozenRows<VideoComposerRow>("./poyo-video-queue.json");
	expect(rows).toStrictEqual([...videoQueueRows]);
	expect(rows).toHaveLength(71);
	for (const row of rows) {
		const draft = createDerivedVideoDraft(row, "A quiet harbor at dawn");
		validateDerivedVideoDraft(row, draft);
		rowPromptLimit(row, draft.prompt);
		for (const field of row.fields)
			for (const value of field.values ?? [])
				chooseVideoOption(row, draft.options, field.wire, value as never);
	}
});
