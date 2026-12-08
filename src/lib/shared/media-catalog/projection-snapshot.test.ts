// The rows each browser projection's reader exports, pinned before the compact format: the
// canonical pin equals the file's SHA-256 as `catalog:derive` wrote it before the trim, and the
// order pin is `JSON.stringify` of the rows as the reader exports them. Update the pins for
// intentional row changes. Each pin hashes named fields, never the whole projection.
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
		"f9d081760e55f09541a7f7b47e3f40c3d3d5f55a2210a61e00a4cafdf35386ba",
	);
	expect(order(videoQueueRows)).toBe(
		"9fef0ef1e3dbc517aa3099d8da5de26381f7d9719b752e376b4cb85ef7cc79d2",
	);
});

test("the image queue rows keep today's values and property order", () => {
	// `JSON.stringify(row.key)` is what the server stores in `image_job.contract`. Re-pinned on
	// purpose for Ideogram 4.6's Images field and its two count bindings (`d02ebc16…` before), and
	// again for S2's six Images fields and count bindings (`564ee45b…` before), S4's six GPT
	// Images fields (`ea9f6333…` before), Kling 4.0's Images on text and edit (S3, `cada7388…`
	// before), S5's six Seedream Images fields (`114e9b7e…` before), Kling O1's and O3's three
	// Images fields (S6, `0facc06a…` before) and Wan 2.7's four Images fields (S7, `e665561e…`
	// before).
	const { publishedAt } = imageProjection;
	expect(canonical({ publishedAt, revision: queueRevision, rows: queueRows })).toBe(
		"37033df40711bf98b5c11bf31810d0f054553f8b09fd74b844dcec3a82955103",
	);
	// S2 adds a price binding to the two Flux 3 Klein rows, and S4–S7 an integer Images field to
	// the six GPT, six Seedream, three Kling O and four Wan 2.7 rows, so their property order
	// changes too, and S3 adds a price binding to Kling 4.0's text row (`1536a554…` before,
	// `22cf5e02…` after S3, `7242da9b…` after S5, `5b5b7e91…` after S6).
	expect(order(queueRows)).toBe("351e53dfab6f44b998adf53d70f8ed006bba3a2392c2f5433b149cf94ab9a248");
});

test("Poyo.ai's picker rows keep today's values and property order, with their provider", () => {
	// Re-pinned on purpose in G10a T3: `poyo-picker.json` states its one provider as
	// `shared.provider: "poyo"`, so every expanded row gains `provider` between `operations` and `queue`. No other field moved:
	// the next test checks the rows without the shared provider.
	expect(canonical({ rows: poyoPickerRows })).toBe(
		"7c68b986c1cf456954ad548e0dcbce2cc5163603943890f5bbc538301f108138",
	);
	expect(order(poyoPickerRows)).toBe(
		"bd5b122d135930ee61fac8ca5a7ec8cde651476a95d107248ae92267f8bfbe55",
	);
});

test("without their provider, Poyo.ai's picker rows match the current compact projection", () => {
	const rows = poyoPickerRows.map(({ provider: _provider, ...row }) => row);
	expect(canonical({ rows })).toBe(
		"801278c32a04b4d4cd343f1c0269b4dd33c74c4977976b6272adbdb91405346c",
	);
	expect(order(rows)).toBe("33e2da4bf5f74fa1ee74039e4e2d2e5dc6c6eb92f383c46b03bb7d59007dae8b");
});
