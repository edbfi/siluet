// G8b T8: every Poyo.ai reference key by name. 10 queue (H3 Max verified, 9 contract-covered) and
// 15 stay Review-only, each with the reason the plan gives it. Flux 3.1's, placed on 2026-12-10, makes 16.
// Host documentation (2026-12-10) queues Seedance 2.0's, 2.0 Mini's and 2.5's: 15 queue, 13 Review-only.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { coverage, inventoryPath, poyoLinkOnlyVideoReferences, renderInventory } from "./coverage";
import { deriveRows } from "./derive";

const result = coverage({ rows: deriveRows() });
const keys = Object.fromEntries(
	result.items
		.filter(
			(item) =>
				item.provider === "poyo" && !item.option && /reference-to-video$/.test(item.operation),
		)
		.map((item) => [item.model, [item.state, item.reason, item.question ?? null]]),
);

const covered = ["contract-covered", "Queue-eligible through the family's verified adapter", null];
const frame = ["unknown", "Poyo.ai does not document this model's video frame size", 11];

test("the 15 queueing reference keys: H3 Max verified and 14 contract-covered", () => {
	expect(keys["h3-max"]).toEqual(["verified", "shipped operation", null]);
	for (const model of [
		"grok-imagine-video-1.5",
		"happy-horse",
		"happy-horse-1.1",
		"seedance-2-fast",
		"wan2.7-reference-to-video",
		"gemini-omni-1.1-flash",
		"gemini-omni-1.2-flash",
		"kling-4.0-flash",
		"seedance-2.5-flash",
		// On Alibaba Cloud's reference-mode ratio (decisions, "Vendor frame evidence").
		"wan3.0-reference-to-video",
		"wan3.0-prime-reference-to-video",
		// On Runway's and BytePlus' pages (owner decisions, 2026-12-10).
		"seedance-2",
		"seedance-2-mini",
		"seedance-2.5",
	])
		expect([model, keys[model]]).toEqual([model, covered]);
});

test("the 13 Review-only reference keys, each with its reason, and one retired", () => {
	expect({
		// Frame hold: no tier, or a tier over the cap, and model pages that return 404 (W, q11).
		"hailuo-03": keys["hailuo-03"],
		// Placed on 2026-12-10 and listed by catalog c7d4ccd: no documented frame size (q11).
		"flux-3.1/reference-to-video": keys["flux-3.1/reference-to-video"],
		// Added at 31c3c39: no reviewed frame size yet (q11). HappyWan's anyOf duration keeps its
		// keys pending (R) behind that hold.
		happywan: keys.happywan,
		"happywan-prime": keys["happywan-prime"],
		"magi-2": keys["magi-2"],
		// Poyo.ai's own field ties their ratio to reference mode (2026-12-10): pro and standard read
		// Runway's O3 sizes and lack one-output evidence, and 4K's stated frames are all over the caps.
		"kling-o3/4K": keys["kling-o3/4K"],
		"kling-o3/pro": keys["kling-o3/pro"],
		"kling-o3/standard": keys["kling-o3/standard"],
		// A WebM example, whose hold Google's Veo page lifted (2026-12-10): the frame hold (q11).
		// Omni Flash's stays: Google's Gemini Omni statement covers text to video alone.
		"omni-flash": keys["omni-flash"],
		"veo3.1-fast-official": keys["veo3.1-fast-official"],
		"veo3.1-quality-official": keys["veo3.1-quality-official"],
		// Its example names no file: a held page (q11).
		"vidu-q4": keys["vidu-q4"],
	}).toEqual({
		"flux-3.1/reference-to-video": frame,
		"hailuo-03": frame,
		happywan: ["pending", "G8b", null],
		"happywan-prime": ["pending", "G8b", null],
		"magi-2": frame,
		"kling-o3/4K": ["pending", "G8b", null],
		"kling-o3/pro": ["pending", "G8b", null],
		"kling-o3/standard": ["pending", "G8b", null],
		"omni-flash": [
			"unknown",
			"Poyo.ai's example output for this model is WebM, which Gallery cannot save yet",
			11,
		],
		"veo3.1-fast-official": frame,
		"veo3.1-quality-official": frame,
		"vidu-q4": ["unknown", "Poyo.ai's example output for this model names no file", 11],
	});
	// Its row schema keeps Kling 4.0 pending (R).
	expect(keys["kling-4.0"]?.[0]).toBe("pending");
	expect(keys["kling-4.0"]?.[1]).toContain("schema uses oneOf in allOf");
	// Veo 3.1 Fast's, held on its frame until its retirement (2026-12-10), is provider unsupported.
	expect(keys["veo3.1-fast"]).toEqual([
		"unsupported",
		"Poyo.ai retired veo3.1-fast and veo3.1-quality, and its catalog and docs no longer list them",
		null,
	]);
	expect(Object.keys(keys)).toHaveLength(29);
});

test("catalog:coverage regenerates the inventory", () => {
	const inventory = readFileSync(inventoryPath, "utf8");
	expect(renderInventory(inventory, result)).toBe(inventory);
});

test("the spec marks G8b delivered and records G8d after it", () => {
	const spec = readFileSync(new URL("../../docs/SPEC-catalog-engine.md", import.meta.url), "utf8");
	expect(spec).toContain("| G8b Poyo.ai image references | **Delivered.**");
	expect(spec.indexOf("| G8b Poyo.ai image references")).toBeLessThan(
		spec.indexOf("| G8d Poyo.ai local reference images"),
	);
});

test("G8d leaves fourteen URL-only admissions and closes one family-level local item", () => {
	expect(poyoLinkOnlyVideoReferences(result.items)).toEqual([
		"gemini-omni-1.1-flash",
		"gemini-omni-1.2-flash",
		"grok-imagine-video-1.5",
		"happy-horse",
		"happy-horse-1.1",
		"kling-4.0-flash",
		"seedance-2",
		"seedance-2-fast",
		"seedance-2-mini",
		"seedance-2.5",
		"seedance-2.5-flash",
		"wan2.7-reference-to-video",
		"wan3.0-prime-reference-to-video",
		"wan3.0-reference-to-video",
	]);
	expect(
		result.tag.some(
			({ family, kind, class: name }) =>
				family === "Poyo.ai video" && kind === "B-local" && name === "local reference images",
		),
	).toBe(false);
});

test("G8d enablement: the README links both providers' terms and privacy policies", () => {
	const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
	for (const link of [
		"[Terms of service](https://poyo.ai/terms)",
		"[Privacy policy](https://poyo.ai/privacy)",
		"[Terms of service](https://toapis.com/terms)",
		"[Privacy policy](https://toapis.com/privacy)",
	])
		expect(readme).toContain(link);
});
