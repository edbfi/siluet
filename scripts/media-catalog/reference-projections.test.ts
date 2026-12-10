// G8b: queueing a reference key changes no other projection. Pin the image rows and their
// contract digests, and the 29 text and 34 frame video rows with the G14b Seedance text cells.
// The browser's composer rows carry no unknown-price reason and no quote.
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
	// On Alibaba Cloud's reference-mode ratio (decisions, "Vendor frame evidence").
	"wan3.0-reference-to-video",
	"wan3.0-prime-reference-to-video",
];

test("the image projection and its contract digests are byte-identical", () => {
	// The client trim wrote the file in the compact format, so its bytes changed on purpose; its
	// rows with the Kling series hash to `d02ebc16…` (projection-snapshot.test.ts). Ideogram 4.6's
	// Images field and count bindings then changed both on purpose: `564ee45b…`. S2's six Images
	// fields and count bindings changed them again: `ea9f6333…`. S4's six GPT Images fields
	// changed them once more: `cada7388…`, S3's Kling 4.0 Images and count
	// bindings after that (`3b240d6b…`), S5's six Seedream Images fields again (`d40b1c95…`),
	// S6's three Kling O Images fields (`daa83bfd…`), S7's four Wan 2.7 Images fields
	// (`96b93179…`), the Kling series' fields, references, count binding and reference file
	// bounds (S9, `c04d9626…`), and Seedream 5.0 Pro's two rows from their model page (`1f4eba6c…`).
	// At 31c3c39 Recraft V4.1's three rows gained an OpenAPI spec, so their D4 evidence reads
	// both schemas and their contracts move (`48c8c8a0…` before). The rows then ship their
	// `expected` type, and Recraft's spec binds its WebP (`96a2081c…` and `6eb52515…` before).
	// Writing each row as an array of its columns changed the file's bytes, not its rows or the
	// contract digests (`2d1ce86a…` before).
	expect(file("../../src/lib/shared/media-catalog/poyo-queue.json")).toBe(
		"ffaedbe867a7f7b207394caece2282f0a491ec4db299cde5199f09543278a543",
	);
	expect(file("../../src/lib/server/providers/poyo/image-contracts.json")).toBe(
		"c4afed2a2e1f1c0ff731af793bcb978f69ccb44274c5a595ce54cdb855578383",
	);
});

test("pin the 29 text and 34 frame video rows on the server and in the composer", () => {
	// Runway Gen-4.5, Seedance 1.0 Pro, Wan 2.6, Kling 2.5 Turbo Pro and Kling 2.6 queue their text
	// on vendor frame bounds. Wan 3.0's four frame rows then offer adaptive at 480p and 720p
	// (`51c6072c…`, `0a94a949…` in the composer). At 31c3c39 Seedance 1.5 Pro's text and two frame
	// rows leave at its retirement, and LTX 2.5's six read both schemas for D4.
	expect(others(server.rows)).toHaveLength(63);
	expect(digest(others(server.rows))).toBe(
		"19d84e82e92570492894fce038983c82a845bd28cfa705e083a6d8ad814db9eb",
	);
	expect(digest(others(videoQueueRows))).toBe(
		"1bc7dcc853eac0f11a99c270453a8834ff0ab222978f81cbea8e2a3b59ea258c",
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
		"wan3.0-prime-reference-to-video",
		"wan3.0-reference-to-video",
	]);
	// The server keeps every row's order.
	for (const row of references) expect(row.references).toHaveProperty("order");
});
