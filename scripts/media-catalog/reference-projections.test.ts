// G8b: queueing a reference key changes no other projection. The image rows, their contract
// digests, and the 25 text and 36 frame video rows stay byte-identical; the browser's composer rows
// carry no unknown-price reason and no quote.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import server from "../../src/lib/server/providers/poyo/video-queue.json";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import composer from "../../src/lib/shared/media-catalog/poyo-video-queue.json";
import { videoQueueRows } from "../../src/lib/shared/media-catalog/video-queue";

const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const file = (path: string) =>
	createHash("sha256")
		.update(readFileSync(new URL(path, import.meta.url)))
		.digest("hex");
const others = <Row extends { key: { operation: string } }>(rows: readonly Row[]) =>
	rows.filter((row) => row.key.operation !== "reference-to-video");

/**
 * The reference keys that queue: H3 Max, verified, the declared and open-absent rows, and the
 * closed-absent rows after the D4 acknowledgement.
 */
const queued = [
	"h3-max",
	"grok-imagine-video-1.5",
	"happy-horse",
	"happy-horse-1.1",
	"seedance-2-fast",
	"wan2.7-reference-to-video",
	// The closed-absent rows.
	"gemini-omni-1.1-flash",
	"gemini-omni-1.2-flash",
	"kling-4.0-flash",
	"seedance-2.5-flash",
];

test("the image projection and its contract digests are byte-identical", () => {
	expect(file("../../src/lib/shared/media-catalog/poyo-queue.json")).toBe(
		"acc1dce402f06ed5c19c673a5c44f7ac9c823855f0927f61515573bddc91d20f",
	);
	expect(file("../../src/lib/server/providers/poyo/image-contracts.json")).toBe(
		"7fa0cc65e181000149c0e01916b0b941fc25948abb9c97ad33acaf20d2b8f0f3",
	);
});

test("the 25 text and 36 frame video rows are byte-identical, on the server and in the composer", () => {
	expect(others(server.rows)).toHaveLength(61);
	expect(digest(others(server.rows))).toBe(
		"47b2dd59e690ba0dff5306ed31b51efefc580d593db0d5dd54c303251f3b2ef8",
	);
	expect(digest(others(videoQueueRows))).toBe(
		"572530de20ce3179ea168e2cf9a9fbdf15cf32374b450ef5f1fc5ddde8b33134",
	);
});

test("the reference rows that queue, and what the browser reads of them", () => {
	const references = server.rows.filter((row) => row.key.operation === "reference-to-video");
	expect(references.map(({ key }) => key.model).sort()).toEqual([...queued].sort());
	const browser = JSON.stringify(composer);
	expect(browser).not.toContain('"unpriced"');
	expect(browser).not.toContain('"quote"');
	// The composer reads a reference row's count, and its order only beside a hint (`hintDisplay`
	// reads nothing else); the wire stays on the server.
	const hintless: string[] = [];
	for (const row of videoQueueRows.filter(
		(entry) => entry.key.operation === "reference-to-video",
	)) {
		const keys = Object.keys((row as { references?: object }).references ?? {});
		expect(keys).toEqual(expect.arrayContaining(["max", "min"]));
		expect([row.key.model, keys.includes("order")]).toEqual([row.key.model, keys.includes("hint")]);
		if (!keys.includes("hint")) hintless.push(row.key.model);
		expect(keys).not.toContain("wire");
		expect(keys).not.toContain("documentedMax");
	}
	expect(hintless.sort()).toEqual([
		"gemini-omni-1.1-flash",
		"gemini-omni-1.2-flash",
		"happy-horse-1.1",
		"wan2.7-reference-to-video",
	]);
	// The server keeps every row's order.
	for (const row of references) expect(row.references).toHaveProperty("order");
});
