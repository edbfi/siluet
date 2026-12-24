// G8b: queueing a reference key changes no other projection. Pin the image rows and their
// contract digests, and E2’s 39 text and 32 frame rows with the G14c Seedance and FLUX text cells.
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
// The E2 non-reference baseline excludes the text and frame keys added later.
const others = <Row extends { key: { model: string; operation: string } }>(rows: readonly Row[]) =>
	rows.filter(
		({ key }) =>
			key.operation !== "reference-to-video" &&
			key.model !== "kling-4.0" &&
			key.model !== "kling-4.5-preview" &&
			key.model !== "pixverse-v7" &&
			!["happywan", "happywan-prime"].includes(key.model) &&
			!(
				key.operation === "first-and-last-frame-to-video" &&
				[
					"kling-3.0/standard",
					"kling-o3/standard",
					"veo3.1-fast-official",
					"veo3.1-quality-official",
				].includes(key.model)
			) &&
			!(key.model === "seedance-2.5" && key.operation.endsWith("frame-to-video")) &&
			!(
				key.operation === "text-to-video" &&
				[
					"seedance-2.6",
					"hailuo-2.3",
					"muse-video-2",
					"wan2.2-text-to-video-fast",
					"flux-3.1/text-to-video",
					"flux-3.1-fast/text-to-video",
				].includes(key.model)
			) &&
			!(
				key.operation === "first-frame-to-video" &&
				[
					"muse-video-2",
					"hailuo-2.3",
					"kling-2.1/standard",
					"kling-3.0-turbo/standard",
					"kling-o3/standard",
					"grok-imagine-video-1.5",
					"happy-horse",
					"happy-horse-1.1",
					"flux-3.1/image-to-video",
				].includes(key.model)
			),
	);

/**
 * The reference keys that queue: H3 Max, verified, the declared and open-absent rows, and the
 * closed-absent rows after the D4 acknowledgement.
 */
const queued = [
	"happywan",
	"happywan-prime",
	"veo3.1-fast-official",
	"veo3.1-quality-official",
	"h3-max",
	"grok-imagine-video-1.5",
	"happy-horse",
	"happy-horse-1.1",
	"seedance-2-fast",
	"wan2.7-reference-to-video",
	"runway-gen-4.5",
	// The closed-absent rows.
	"flux-3.1/reference-to-video",
	"gemini-omni-1.1-flash",
	"gemini-omni-1.2-flash",
	"kling-4.0",
	"kling-4.0-flash",
	"magi-2",
	"muse-video-2",
	"pixverse-v7",
	"seedance-2.5-flash",
	// On Alibaba Cloud's reference-mode ratio (decisions, "Vendor frame evidence").
	"wan3.0-reference-to-video",
	"wan3.0-prime-reference-to-video",
	// On Runway's and BytePlus' pages (owner decisions, 2026-12-10).
	"seedance-2",
	"seedance-2-mini",
	"seedance-2.5",
];

test("the image projection keeps the reviewed contracts under the current catalog", () => {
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
	// contract digests (`2d1ce86a…` before). Nano Banana 3's text and edit rows then queued on its
	// docs page, its 8K held (`ffaedbe8…` and `c4afed2a…` before), and refused a transparent JPEG
	// (`1207fa6f…` and `485eaf04…` before). The c7d4ccd re-pin moves the file's revision and date
	// alone (`10d0ca07…` before); the contract digests stand.
	// Tabulating field descriptors changes only the encoded bytes (`35ca8fdc…` before).
	// ecfa180 updates the file’s revision and date; image rows and contract digests stand.
	// G6 adds the preferred palette and background to the three Recraft raster rows.
	// FLUX.1 Dev and Schnell add six size presets on text requests only.
	// Wan 2.7 Image and Pro add six size presets on text and edit.
	// Kling Image 4.0 binds 31 positions on the edit and, by inference, the ordered series.
	// Kling O1 and O3 offer elements. The contract digests above stand.
	expect(file("../../src/lib/shared/media-catalog/poyo-queue.json")).toBe(
		"fe0704c9834516e3f9cf22acab9666d724c07533c9038c5e01d0298fa34349c1",
	);
	expect(file("../../src/lib/server/providers/poyo/image-contracts.json")).toBe(
		"5b697359eda951f4b1e4250aacb2272504bdfeb44dd71ed52ebb53af2d223eee",
	);
});

test("the 39 text and 32 frame rows from E2 include C2’s one text setting", () => {
	// Runway Gen-4.5, Seedance 1.0 Pro, Wan 2.6, Kling 2.5 Turbo Pro and Kling 2.6 queue their text
	// on vendor frame bounds. Wan 3.0's four frame rows then offer adaptive at 480p and 720p
	// (`51c6072c…`, `0a94a949…` in the composer). At 31c3c39 Seedance 1.5 Pro's text and two frame
	// rows leave at its retirement, and LTX 2.5's six read both schemas for D4. On 2026-12-10
	// MAGI-2's and Kling 3.0's and 3.0 Turbo's Standard and Pro text rows queue on their model pages
	// (`19d84e82…` and `1bc7dcc8…` before), and MAGI-2's text then drops `auto` (`6920c6be…` and `c097474e…` before),
	// then holds 21:9 over the caps and 4:3 and 3:4 as an area tier (`db1758ad…` and `77d23367…` before), and its and Turbo's
	// unpriced reason now names the missing resolution table (`9ae0beae…` before). Later that day
	// Veo 3.1 Fast's and Quality's text and first-and-last-frame rows leave at their retirement, and
	// Lite's text contract binds its own spec input (`61ac0d17…` and `f7ef67d1…` before). The text
	// rows of Veo 3.1 Fast, Quality and Lite Official and Omni Flash then join, their WebM example
	// holds lifted on documentation; without them the 64 rows keep `8694f737…` and `937adbf0…`.
	// C2 changes only Seedance 2.5 text (537a51b1… server, 396b474b… composer before).
	// Their Review then names Google's statement for Omni Flash and Lite's checked request
	// (`7a1fb707…` before), then words Omni Flash's as far as Google's inline delivery goes and names
	// Lite's check as text-to-video (`459f567e…` before); the composer's rows do not change. Host
	// documentation's frame sizes then queue Hailuo 02's and Kling O3 Standard's and Pro's text
	// (2026-12-10). G14c opens five cells across the Seedance and FLUX text rows
	// (`1f049749…` and `b91c858c…` before).
	// ecfa180 rebinds Omni 1.1’s text and frame contracts to the narrower REST input. Their composer fields stand.
	// Only MAGI-2 gains 4:3 and 3:4 in this text and frame projection.
	// The Runware re-pin changes only the Seedance 2.5 server contract.
	// MAGI-2 and both Kling Turbo text contracts bind requested seconds (1d228333… before).
	// Seedance 2.5 Flash text offers Auto at both tiers (c0f09ca5… and 1bf7010d… before).
	// Seedance 2 Fast and Mini text offer it too (8697a1d2… and c946b8c5… before).
	// All six Seedance 2 frame rows offer Auto at 480p and 720p. Their defaults stay fixed.
	// C2 adds 480p and 720p Auto only to Seedance 2.5 text.
	// Standard text then gains those same two Auto choices under its own calibration.
	// Kling 2.5 Turbo Pro gains its three ratios only on text.
	expect(others(server.rows)).toHaveLength(71);
	expect(digest(others(server.rows))).toBe(
		"d7baf6738b6a45b5076906d5696cdf0e7ccbb636d8ca8963928dce200ebd1bbd",
	);
	expect(digest(others(videoQueueRows))).toBe(
		"ac8337a69e5e6e2e23b28ab412f7832c5ea646af1c2af6446bbd47cfb89a025a",
	);
	const hosted = ["hailuo-02", "kling-o3/pro", "kling-o3/standard"];
	const withoutHosted = <Row extends { key: { model: string } }>(rows: readonly Row[]) =>
		rows.filter((row) => !hosted.includes(row.key.model));
	expect(digest(withoutHosted(others(server.rows)))).toBe(
		"b6d763f3aaa4d36ba7eac673ed47a99be0da5159adb76b46a75e91dcb71555dc",
	);
	expect(digest(withoutHosted(others(videoQueueRows)))).toBe(
		"adbb3c79dd10b81d03d6282feffeacaf72997eebb3936b9a6d7f67e2dfde8295",
	);
	const lifted = [
		"omni-flash",
		"veo3.1-fast-official",
		"veo3.1-lite-official",
		"veo3.1-quality-official",
	];
	const without = <Row extends { key: { model: string } }>(rows: readonly Row[]) =>
		rows.filter((row) => ![...lifted, ...hosted].includes(row.key.model));
	expect(digest(without(others(server.rows)))).toBe(
		"3c65f22d1528eaaa4067463531af31888766ffd0d34fb78a1d00b5dec1501f86",
	);
	expect(digest(without(others(videoQueueRows)))).toBe(
		"10550ea07a1546cfcab1ad3c9ae52e0df1922082361c76c37ed8446167eaaec1",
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
		"flux-3.1/reference-to-video",
		"gemini-omni-1.1-flash",
		"gemini-omni-1.2-flash",
		"happy-horse-1.1",
		"magi-2",
		"runway-gen-4.5",
		// Its reference field quotes no prompt naming (2026-12-10).
		"seedance-2-mini",
		"veo3.1-fast-official",
		"veo3.1-quality-official",
		"wan2.7-reference-to-video",
		"wan3.0-prime-reference-to-video",
		"wan3.0-reference-to-video",
	]);
	// The server keeps every row's order.
	for (const row of references) expect(row.references).toHaveProperty("order");
});
