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
		"d02ebc16d8fdd5adefb27d82bc8375afda17d53d9e7ed494d188955d64d7cd10",
	);
	expect(order(queueRows)).toBe("2eb5352ddd22f4b00b98a814f875f909d5fa65aa5e87cd9a2935df15063c9049");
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
