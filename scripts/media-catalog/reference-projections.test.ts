// G8b: queueing a reference key changes no other projection. Pin the image rows and their
// contract digests, and the 30 text and 36 frame video rows with the G14b Seedance text cells.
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
	// bounds (S9, `c04d9626…`), and Seedream 5.0 Pro's two rows from their model page last.
	expect(file("../../src/lib/shared/media-catalog/poyo-queue.json")).toBe(
		"1f4eba6cf2fb7eb2062bc5dbbc98966eab25c5c86798f0e988cf5fb824ab3de4",
	);
	expect(file("../../src/lib/server/providers/poyo/image-contracts.json")).toBe(
		"48c8c8a00f6d743d98a375ae4d30cc0a71d4026983cd87206573fd49736d8ead",
	);
});

test("pin the 30 text and 36 frame video rows on the server and in the composer", () => {
	// Runway Gen-4.5, Seedance 1.0 Pro, Wan 2.6, Kling 2.5 Turbo Pro and Kling 2.6 queue their text
	// on vendor frame bounds. Wan 3.0's four frame rows then offer adaptive at 480p and 720p.
	expect(others(server.rows)).toHaveLength(66);
	expect(digest(others(server.rows))).toBe(
		"51c6072c8e04ed07889b7cdd3f5097745ce7b4b841e28731570fdb1a993711e2",
	);
	expect(digest(others(videoQueueRows))).toBe(
		"0a94a949f96992a1d4417bf55870334ee99920997d140901e6d1dbb26c9d1feb",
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
