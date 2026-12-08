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
	// (`805f4435…` and order `9481c021…` before).
	const { publishedAt } = videoProjection;
	expect(canonical({ publishedAt, revision: videoQueueRevision, rows: videoQueueRows })).toBe(
		"4e3407ce5ccd9fe23ea42b9bfec30001c5f2ccef44cf6a97448788525174cc63",
	);
	expect(order(videoQueueRows)).toBe(
		"61200757d3fd5e3e85345107d11de40520a75fec42800d7801598260ce3a42c7",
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
	// before).
	const { publishedAt } = imageProjection;
	expect(canonical({ publishedAt, revision: queueRevision, rows: queueRows })).toBe(
		"12659742766045eee6abadec8480458d6377d6ca7d953cf03a1c4e138e100aa9",
	);
	// S2 adds a price binding to the two Flux 3 Klein rows, and S4–S7 an integer Images field to
	// the six GPT, six Seedream, three Kling O and four Wan 2.7 rows, so their property order
	// changes too, and S3 adds a price binding to Kling 4.0's text row (`1536a554…` before,
	// `22cf5e02…` after S3, `7242da9b…` after S5, `5b5b7e91…` after S6). S9 gives the Kling
	// series fields, references with their file bounds and a price binding (`351e53df…` before),
	// and Seedream 5.0 Pro's two rows follow (`9f965b98…` before).
	expect(order(queueRows)).toBe("e8554c349d0a0e5c964679ab9de0235064f2e66b01654718eea931d1f75c119e");
});

test("Poyo.ai's picker rows keep today's values and property order, with their provider", () => {
	// Re-pinned on purpose in G10a T3: `poyo-picker.json` states its one provider as
	// `shared.provider: "poyo"`, so every expanded row gains `provider` between `operations` and `queue`. No other field moved:
	// the next test checks the rows without the shared provider. Seedream 5.0 Pro's rows then
	// moved to Queue (`9090f090…` before; without the provider, `5c9ac04a…`).
	expect(canonical({ rows: poyoPickerRows })).toBe(
		"10eca1de5e281fa6d94ef81122c6ce428e9968e4d9765de6ae3ca031b9373739",
	);
	expect(order(poyoPickerRows)).toBe(
		"ea160db0c06d5b3c9fd0ec25006de7b236f05b04b824d20d3fef75b06f380b3e",
	);
});

test("without their provider, Poyo.ai's picker rows match the current compact projection", () => {
	const rows = poyoPickerRows.map(({ provider: _provider, ...row }) => row);
	expect(canonical({ rows })).toBe(
		"16a10efaf9c8962f6fb04047fdc0cfd4cd53f8bcaac1c3e30e678246564b0154",
	);
	expect(order(rows)).toBe("d960c679e00cae29bc4ed98dadb7598aaa37e7d37921a8a591ce3f66e1bb9f71");
});
