// G15 T3: the fields whose documented value follows the input image, marked outside the contract
// digest, and the frame rows' follow values and shape fields.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { inputFollowing } from "../../src/lib/server/providers/poyo/catalog/frames/input-following";
import { followNotes } from "../../src/lib/shared/media-catalog/follow-notes";
import { poyoQueueRows as queueRows } from "../../src/lib/shared/media-catalog/image-queue";
import { videoQueueRows } from "../../src/lib/shared/media-catalog/video-queue";
import { followsVideoInput } from "../../src/lib/shared/video-studio/derived-video";
import { deriveRows } from "./derive";
import { imageContractsPath, queueProjection } from "./queue";
import { type BuiltQueueRow, shippedRow } from "./queue-build";
import catalog from "./sources/poyo-0460d4a.json";

type Field = { wire: string; values?: unknown[]; optional?: true; follows?: string };
type Row = {
	key: { model: string; operation: string };
	fields: Field[];
	cells?: { fields: string[]; offered: Record<string, unknown>[] };
};

const projection = queueProjection(deriveRows());
const images = queueRows as unknown as Row[];
// The frame rows as the composer offers them.
const frames = (videoQueueRows as unknown as Row[]).filter(
	({ key }) => key.operation !== "text-to-video",
);
const edit = "reference-image-edit";

test("five edit size fields follow the input: auto on Ideogram and MiniMax, omitted on MAI 2.7", () => {
	const marked = images.flatMap(({ key, fields }) =>
		fields.flatMap((field) =>
			field.follows ? [`${key.model} ${key.operation} ${field.wire} ${field.follows}`] : [],
		),
	);
	expect(marked.sort()).toEqual([
		`ideogram-v4.5-edit ${edit} size auto`,
		`ideogram-v4.6-edit ${edit} size auto`,
		`mai-image-2.7 ${edit} size omit`,
		`mai-image-2.7-flash ${edit} size omit`,
		`minimax-h3-image ${edit} size auto`,
	]);
	// No text-to-image row has an input for its value to follow.
	expect(
		images.filter(
			({ key, fields }) =>
				key.operation === "text-to-image" && fields.some((field) => field.follows),
		),
	).toEqual([]);
	// The follow value is offered, or the field may be left out.
	for (const { fields } of images)
		for (const field of fields.filter((item) => item.follows))
			expect(
				field.follows === "omit" ? field.optional : field.values?.includes(field.follows),
			).toBeTruthy();
});

test("each follow note quotes its field's description in the catalog schema it is bound to", () => {
	expect(followNotes).toHaveLength(5);
	const entries = (catalog as { entries: { model_id: string }[] }).entries;
	for (const note of followNotes) {
		const entry = JSON.stringify(entries.find((item) => item.model_id === note.model));
		expect(entry).toContain(note.quote);
		const built = projection.rows.find(
			({ key }) => key.model === note.model && key.operation === note.operation,
		) as BuiltQueueRow;
		expect(built.schemas.catalog).toBe(note.schemaSha256);
	}
});

test("a follow note bound to another schema digest goes stale and marks nothing", () => {
	const built = projection.rows.find(
		({ key }) => key.model === "minimax-h3-image" && key.operation === edit,
	) as BuiltQueueRow;
	const size = (row: Row) => row.fields.find((field) => field.wire === "size");
	expect(size(shippedRow(built) as unknown as Row)?.follows).toBe("auto");
	const repinned = { ...built, schemas: { ...built.schemas, catalog: "0".repeat(64) } };
	expect(size(shippedRow(repinned) as unknown as Row)).not.toHaveProperty("follows");
});

test("follows sits outside the contract digest, so every image digest is unchanged", () => {
	const digests = JSON.parse(readFileSync(imageContractsPath, "utf8")) as Record<string, string>;
	for (const built of projection.rows) {
		expect(JSON.stringify(built)).not.toContain('"follows"');
		if (Object.hasOwn(digests, `${built.key.model} ${built.key.operation}`))
			expect(digests[`${built.key.model} ${built.key.operation}`]).toBe(built.contract);
	}
});

test("a frame row follows the input only where its source documents that behavior", () => {
	let offering = 0;
	for (const row of videoQueueRows) {
		const { key, cells } = row;
		if (key.operation === "text-to-video") continue;
		// A held cell is never offered: seedance-2's `auto` stays listed but unselectable.
		const offered = (cells?.offered ?? []).some((cell) =>
			followsVideoInput(row, cell.aspect_ratio),
		);
		if (!offered) continue;
		offering++;
		const record = inputFollowing.find(
			(item) => item.model === key.model && item.operations.includes(key.operation),
		);
		expect({ key, auto: record?.auto }).toEqual({ key, auto: expect.any(String) });
	}
	// flux-3-max/image-to-video, LTX 2.5 Fast and Pro, and Wan 3.0 and its Prime on Alibaba Cloud's
	// words, each on both frame operations.
	expect(offering).toBe(10);
});

test("no edit or frame row has both an aspect_ratio and a size field", () => {
	for (const { key, fields } of [...images.filter(({ key }) => key.operation === edit), ...frames])
		expect({
			key,
			both: fields.some((f) => f.wire === "aspect_ratio") && fields.some((f) => f.wire === "size"),
		}).toEqual({ key, both: false });
});
