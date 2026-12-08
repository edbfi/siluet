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
		"29169fa426d6bd64490290a9f5fa35114e9a1e6316f6bc9cd959fbed40efab1b",
	);
	expect(order(videoQueueRows)).toBe(
		"cae2afdd0edd0fb286a34ba60aa2ef3d94320998f61b160467a42a8cbb260c92",
	);
});

test("the image queue rows keep today's values and property order", () => {
	// `JSON.stringify(row.key)` is what the server stores in `image_job.contract`. Re-pinned on
	// purpose for Ideogram 4.6's Images field and its two count bindings (`d02ebc16…` before), and
	// again for S2's six Images fields and count bindings (`564ee45b…` before), S4's six GPT
	// Images fields (`ea9f6333…` before), Kling 4.0's Images on text and edit (S3, `cada7388…`
	// before), S5's six Seedream Images fields (`114e9b7e…` before) and Kling O1's and O3's three
	// Images fields (S6, `0facc06a…` before).
	const { publishedAt } = imageProjection;
	expect(canonical({ publishedAt, revision: queueRevision, rows: queueRows })).toBe(
		"e665561e87c11ae49b0219c9f31f8a1523127d8fe23f314c453475f0effcf9c8",
	);
	// S2 adds a price binding to the two Flux 3 Klein rows, and S4, S5 and S6 an integer Images
	// field to the six GPT, six Seedream and three Kling O rows, so their property order changes
	// too, and S3 adds a price binding to Kling 4.0's text row (`1536a554…` before, `22cf5e02…`
	// after S3, `7242da9b…` after S5).
	expect(order(queueRows)).toBe("5b5b7e91e021a7cb535e8e660847f6447c3b64d5f28d8e6b3cc1741a6c259d37");
});

test("Poyo.ai's picker rows keep today's values and property order, with their provider", () => {
	// Re-pinned on purpose in G10a T3: `poyo-picker.json` states its one provider as
	// `shared.provider: "poyo"`, so every expanded row gains `provider` between `operations` and `queue`. No other field moved:
	// the next test checks the rows without the shared provider.
	expect(canonical({ rows: poyoPickerRows })).toBe(
		"12a5718ba302ee37f860b5b538efeed9a28b00ec9598760bffcaa9ad4aae536a",
	);
	expect(order(poyoPickerRows)).toBe(
		"eb9fae6fbf02d2b12a1011b690f1feec2020dd07460aac902ccd31597e5b42ab",
	);
});

test("without their provider, Poyo.ai's picker rows match the current compact projection", () => {
	const rows = poyoPickerRows.map(({ provider: _provider, ...row }) => row);
	expect(canonical({ rows })).toBe(
		"90f1f3e4488707e79504e31b8e35cf9b05752b56eb2f754fa609062197bfa86d",
	);
	expect(order(rows)).toBe("3b1617925aff5b40168480b24fea07dc6a367880f06858581a80059f33436c09");
});
