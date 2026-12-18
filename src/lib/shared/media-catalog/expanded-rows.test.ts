// Expanded rows share their table entries by reference, so no helper may write to a row. Each
// test expands a fresh parse of a projection, deep-freezes it (frozen objects throw on a write in
// strict mode) and runs the helpers the composers and Review run over every row. Fresh rows keep
// the freeze out of the reader modules' rows, which other tests in the same run read.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { derivedWording } from "../image-studio/catalog-review";
import {
	chooseOption,
	createDerivedDraft,
	type DerivedDraft,
	validateDerivedDraft,
} from "../image-studio/derived";
import { buildPoyoDerivedTemplate } from "../image-studio/poyo-derived";
import {
	chooseVideoOption,
	createDerivedVideoDraft,
	rowPromptLimit,
	validateDerivedVideoDraft,
} from "../video-studio/derived-video";
import { poyoQueueRows as queueRows } from "./image-queue";
import {
	pickerGroups,
	pickerRows,
	queueImageRows,
	queueVideoRows,
	type ReviewOnlyRow,
	reviewOnlyImageRows,
	reviewOnlyVideoRows,
} from "./picker";
import { expandRows, type Tabulated } from "./projection-tables";
import { expandQueueRows, type TabulatedQueue } from "./queue-fields-projection";
import type { ImageQueueRow } from "./queue-row";
import { expandVideoComposerRows } from "./video-cells-projection";
import { videoQueueRows } from "./video-queue";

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

test("video projections expand the other tables when no row has a cell", () => {
	const { cells: _cells, ...row } = videoQueueRows[0];
	const projection = { rows: [{ ...row, prompt: 0 }], tables: { prompt: [row.prompt] } };
	expect(expandVideoComposerRows(projection)).toEqual([row]);
});

test("the video composer's helpers never write to a row", () => {
	const rows = deepFreeze(
		expandVideoComposerRows(
			JSON.parse(
				readFileSync(new URL("./poyo-video-queue.json", import.meta.url), "utf8"),
			) as Tabulated,
		),
	);
	expect(rows).toStrictEqual([...videoQueueRows]);
	// 75 since Seedance 1.5 Pro's three rows left at its retirement (31c3c39), and 80 since MAGI-2's
	// and Kling 3.0's and 3.0 Turbo's Standard and Pro text rows queued (2026-12-10). 76 since Veo 3.1
	// Fast's and Quality's text and first-and-last-frame rows left at their retirement (2026-12-10).
	// 80 since the lifted WebM example holds queue four text rows (2026-12-10), and 86 since host
	// and maker frame documentation queues three text and three reference rows the same day.
	// C1 adds three first-frame keys. Wan 2.2 Fast and Flux 3.1 add three text keys.
	// Seedance 2.5 adds two frame keys and Flux 3.1 adds one frame and one reference key.
	// MAGI-2 adds one reference key and Veo Official adds four image modes.
	expect(rows).toHaveLength(113);
	const link = (name: string) => `https://media.example.com/${name}.png`;
	for (const row of rows) {
		// A frame or reference row validates whole only with its links.
		const draft = createDerivedVideoDraft(
			row,
			"A quiet harbor at dawn",
			row.frames?.map(({ role }) => link(role)),
			row.references &&
				Array.from({ length: row.references.min }, (_, index) => link(`reference-${index}`)),
		);
		expect([row.key.model, row.key.operation, validateDerivedVideoDraft(row, draft).ok]).toEqual([
			row.key.model,
			row.key.operation,
			true,
		]);
		rowPromptLimit(row, draft.prompt);
		for (const field of row.fields)
			for (const value of field.values ?? [])
				chooseVideoOption(row, draft.options, field.wire, value as never);
	}
});

test("the image composer's and Review's helpers never write to a row", () => {
	const rows = deepFreeze(
		expandQueueRows<ImageQueueRow>(
			JSON.parse(
				readFileSync(new URL("./poyo-queue.json", import.meta.url), "utf8"),
			) as TabulatedQueue,
		),
	);
	expect(rows).toStrictEqual([...queueRows]);
	// 68 with G5 translation.
	expect(rows).toHaveLength(68);
	const links = (count = 0) =>
		Array.from({ length: count }, (_, index) => ({
			kind: "url" as const,
			url: `https://media.example.com/${index}.png`,
		}));
	for (const row of rows) {
		const empty = createDerivedDraft(row, "A quiet harbor at dawn");
		const draft: DerivedDraft = {
			...empty,
			...(row.key.operation === "image-translation" && {
				options: { ...empty.options, target_language: "ja" },
			}),
			...(row.references && { references: links(row.references.min) }),
			...(row.guides && { guides: links(row.guides.min) }),
		};
		expect([row.key.model, validateDerivedDraft(row, draft).ok]).toEqual([row.key.model, true]);
		buildPoyoDerivedTemplate(row, draft);
		derivedWording(row, draft.options);
		for (const field of row.fields)
			for (const value of field.values ?? []) chooseOption(row, draft.options, field.wire, value);
	}
});

test("the picker's four groups never write to a row", () => {
	const rows = [
		...frozenRows<ReviewOnlyRow>("./poyo-picker.json"),
		...frozenRows<ReviewOnlyRow>("./toapis-picker.json"),
	];
	expect(rows).toStrictEqual([...pickerRows]);
	// 170 Poyo.ai rows since 31c3c39 added HappyWan, HappyWan Prime, MAGI-2 and Nano Banana 3, 174
	// since the docs index listed Flux 3.1's four IDs (2026-12-10), and 40 ToAPIs image rows since
	// its ledger added both Nano Banana 3 pages. The 11 Midjourney IDs bring Poyo.ai to 185.
	// The ToAPIs ledger adds Seedream Lite, Pro Global and Muse Image for Review only.
	expect(rows).toHaveLength(191 + 43);
	// The video Review-only list adds ToAPIs' held text keys after the projected rows.
	expect(pickerGroups(rows)).toStrictEqual({
		queueImageRows,
		reviewOnlyImageRows,
		queueVideoRows,
		reviewOnlyVideoRows: reviewOnlyVideoRows.filter(({ provider }) => provider === "poyo"),
	});
});
