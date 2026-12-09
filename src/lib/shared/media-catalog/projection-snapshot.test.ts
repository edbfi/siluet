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
	// Re-pinned on purpose when Wan 3.0's frame rows offered adaptive at 480p and 720p
	// (`805f4435…` and order `9481c021…` before), and when its two reference rows queued
	// (`4e3407ce…` before), and when those held 1080p (`9f2dcf74…` and order `b5b3199a…` before).
	// The 31c3c39 re-pin moves the revision, drops retired Seedance 1.5 Pro's three rows and reads
	// LTX 2.5's D4 from both schemas (`819d18c0…` and order `1fa37f04…` before).
	const { publishedAt } = videoProjection;
	expect(canonical({ publishedAt, revision: videoQueueRevision, rows: videoQueueRows })).toBe(
		"30cfe2b358ea086c9c9c8db4f25da5a0b511bc91045bccefd81d95ac6ce67c71",
	);
	expect(order(videoQueueRows)).toBe(
		"97f3b6f0c22a6b06d4dc6da82a79684f61e3b8d82eb18a020206d7c680810306",
	);
});

test("the image queue rows keep today's values and property order", () => {
	// `JSON.stringify(row.key)` is what the server stores in `image_job.contract`. Re-pinned on
	// purpose for Ideogram 4.6's Images field and its two count bindings (`d02ebc16…` before), and
	// again for S2's six Images fields and count bindings (`564ee45b…` before), S4's six GPT
	// Images fields (`ea9f6333…` before), Kling 4.0's Images on text and edit (S3, `cada7388…`
	// before), S5's six Seedream Images fields (`114e9b7e…` before), Kling O1's and O3's three
	// Images fields (S6, `0facc06a…` before), Wan 2.7's four Images fields (S7, `e665561e…`
	// before) and the Kling series' fields, references, count binding and reference file bounds (S9,
	// `37033df4…` before). Seedream 5.0 Pro's two rows then queue on their model page (`ef26c5b5…`
	// before). The 31c3c39 re-pin moves the revision and reads Recraft V4.1's D4 from both
	// schemas (`12659742…` before). Rows then ship their `expected` type, and Recraft V4.1's three
	// rows their spec's WebP (`438a17a8…` before).
	const { publishedAt } = imageProjection;
	expect(canonical({ publishedAt, revision: queueRevision, rows: queueRows })).toBe(
		"54d5f7a2a52c0a06f7b9de575f8aa2ab9ca3437a6e0f1663bbd06da5fb97137b",
	);
	// S2 adds a price binding to the two Flux 3 Klein rows, and S4–S7 an integer Images field to
	// the six GPT, six Seedream, three Kling O and four Wan 2.7 rows, so their property order
	// changes too, and S3 adds a price binding to Kling 4.0's text row (`1536a554…` before,
	// `22cf5e02…` after S3, `7242da9b…` after S5, `5b5b7e91…` after S6). S9 gives the Kling
	// series fields, references with their file bounds and a price binding (`351e53df…` before),
	// and Seedream 5.0 Pro's two rows follow (`9f965b98…` before), then Recraft V4.1's D4 at
	// 31c3c39 (`e8554c34…` before), and the shipped `expected` type (`3853287d…` before).
	expect(order(queueRows)).toBe("f88a284ddb89c038155c024e3bd72bef38a5a6ee52593132a7dd97d6d845dc90");
});

test("Poyo.ai's picker rows keep today's values and property order, with their provider", () => {
	// Re-pinned on purpose in G10a T3: `poyo-picker.json` states its one provider as
	// `shared.provider: "poyo"`, so every expanded row gains `provider` between `operations` and `queue`. No other field moved:
	// the next test checks the rows without the shared provider. Seedream 5.0 Pro's rows then
	// moved to Queue (`9090f090…` before; without the provider, `5c9ac04a…`), and then Wan 3.0's
	// reference rows (`10eca1de…`; without the provider, `16a10efa…`). The 31c3c39 re-pin adds
	// four Review-only rows and retires Seedance 1.5 Pro's (`da2e4c70…` and order `8c613d0b…`
	// before; without the provider, `50eecbd1…` and `a5825733…`). Its review names HappyWan's
	// anyOf duration as its reason (`60535baf…` and order `73693d00…` before; without the
	// provider, `16ea32f3…` and `8cf834a3…`). MAGI-2 and Nano Banana 3 then say Siluet has yet to
	// record their output count (`bcfa3f28…` and order `2f26e04b…` before; without the provider,
	// `d105adad…` and `37a24e4b…`).
	expect(canonical({ rows: poyoPickerRows })).toBe(
		"882eb7dd7d6d1b2789dcda014e61b24303c8b5a3239ab0f9499772f95b32f87e",
	);
	expect(order(poyoPickerRows)).toBe(
		"38bdd9badeaf5995ec71f1db0c085fc013e3d77d0dda61f42191066daa61b2b7",
	);
});

test("without their provider, Poyo.ai's picker rows match the current compact projection", () => {
	const rows = poyoPickerRows.map(({ provider: _provider, ...row }) => row);
	expect(canonical({ rows })).toBe(
		"b1f15ffc3b8ce2743b1ce74c7b48e1315ac1345db9a9e06b1be4824d79b34121",
	);
	expect(order(rows)).toBe("cfd5cf4ee222fa471b8cc42adee71c93d55b890d852ed8201acc2a72b6daa80f");
});
