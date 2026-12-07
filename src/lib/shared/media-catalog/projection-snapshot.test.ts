// The rows each browser projection's reader exports, pinned before the compact format: the
// canonical pin equals the file's SHA-256 as `catalog:derive` wrote it before the trim, and the
// order pin is `JSON.stringify` of the rows as the reader exports them. Only the read path may
// change; these digests may not. Each pin hashes named fields, never the whole projection.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { canonicalJson } from "./canonical";
import { queueRevision, poyoQueueRows as queueRows } from "./image-queue";
import { poyoPickerRows } from "./picker";
import imageProjection from "./poyo-queue.json";
import videoProjection from "./poyo-video-queue.json";
import { videoQueueRevision, videoQueueRows } from "./video-queue";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const canonical = (value: object) => sha256(`${canonicalJson(value)}\n`);
const order = (rows: readonly unknown[]) => sha256(JSON.stringify(rows));

test("the video composer states each cell field once for its positional values", () => {
	for (const { fields, offered } of videoProjection.tables.cells)
		expect(
			offered.every((values) => Array.isArray(values) && values.length === fields.length),
		).toBe(true);
});

test("the video composer rows keep today's values and property order", () => {
	const { publishedAt } = videoProjection;
	expect(canonical({ publishedAt, revision: videoQueueRevision, rows: videoQueueRows })).toBe(
		"c5a0b82c260f20bb6f0a3d3d6c16c13db53f25174443d5ab205f9d3eababa010",
	);
	expect(order(videoQueueRows)).toBe(
		"a3ad28ed99b99fd4115918b8b5e5b8dd2936ca5a6586674fd258db0422ec48b2",
	);
});

test("the image queue rows keep today's values and property order", () => {
	// `JSON.stringify(row.key)` is what the server stores in `image_job.contract`.
	const { publishedAt } = imageProjection;
	expect(canonical({ publishedAt, revision: queueRevision, rows: queueRows })).toBe(
		"acc1dce402f06ed5c19c673a5c44f7ac9c823855f0927f61515573bddc91d20f",
	);
	expect(order(queueRows)).toBe("c0d53602ac1ee14f88d5019275af9260b1cc73f2c8607d2cc1e06a1c426a0c16");
});

test("Poyo.ai's picker rows keep today's values and property order, with their provider", () => {
	// Re-pinned on purpose in G10a T3: `poyo-picker.json` states its one provider as
	// `shared.provider: "poyo"`, so every expanded row gains `provider` between `operations` and `queue`. No other field moved:
	// the test below removes it and gets the client trim's pins back.
	expect(canonical({ rows: poyoPickerRows })).toBe(
		"a29147aeda144620378dfb4ef8a9a59932f1d8f39021a7b600517f012c2d118e",
	);
	expect(order(poyoPickerRows)).toBe(
		"b92246d70bc4cd66647f052aca932a44c0e310ade66b5eb09edfb1b9b1bb2f5e",
	);
});

test("without their provider, Poyo.ai's picker rows match the client trim's pins exactly", () => {
	const rows = poyoPickerRows.map(({ provider: _provider, ...row }) => row);
	expect(canonical({ rows })).toBe(
		"c9cce02c6bf3c3306c83286a0394e2f8c2b12d31a6744af8b5dbecb094f06cfd",
	);
	expect(order(rows)).toBe("17ea4729be27450a27752d413a0e49bf2c51a0e3fd67e99fa46f7335b3f404ec");
});
