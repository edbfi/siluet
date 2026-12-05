// G8b T8: every Poyo.ai reference key by name. 10 queue (H3 Max verified, 9 contract-covered) and
// 15 stay Review-only, each with the reason the plan gives it; the inventory regenerates at 1,834, at 1,830 after G10a T2's ToAPIs stub verdicts,
// and at 1,950 once ToAPIs H3 qualifies its text-to-image classes.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { coverage, inventoryPath, renderInventory } from "./coverage";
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
const webm = [
	"unknown",
	"Poyo.ai's example output for this model is WebM, which Gallery cannot save yet",
	11,
];

test("the 10 queueing reference keys: H3 Max verified and 9 contract-covered", () => {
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
	])
		expect([model, keys[model]]).toEqual([model, covered]);
});

test("the 15 Review-only reference keys, each with its reason", () => {
	expect({
		// Frame hold: no tier, or a tier over the cap, and model pages that return 404 (W, q11).
		"hailuo-03": keys["hailuo-03"],
		"kling-o3/4K": keys["kling-o3/4K"],
		"kling-o3/pro": keys["kling-o3/pro"],
		"kling-o3/standard": keys["kling-o3/standard"],
		// A WebM example, the output hold read first (q11).
		"omni-flash": keys["omni-flash"],
		"veo3.1-fast-official": keys["veo3.1-fast-official"],
		"veo3.1-quality-official": keys["veo3.1-quality-official"],
		// No reference-mode ratio evidence (W, q11).
		"seedance-2": keys["seedance-2"],
		"seedance-2-mini": keys["seedance-2-mini"],
		"seedance-2.5": keys["seedance-2.5"],
		"veo3.1-fast": keys["veo3.1-fast"],
		"wan3.0-reference-to-video": keys["wan3.0-reference-to-video"],
		"wan3.0-prime-reference-to-video": keys["wan3.0-prime-reference-to-video"],
		// Its example names no file: a held page (q11).
		"vidu-q4": keys["vidu-q4"],
	}).toEqual({
		"hailuo-03": frame,
		"kling-o3/4K": frame,
		"kling-o3/pro": frame,
		"kling-o3/standard": frame,
		"omni-flash": webm,
		"veo3.1-fast-official": webm,
		"veo3.1-quality-official": webm,
		"seedance-2": frame,
		"seedance-2-mini": frame,
		"seedance-2.5": frame,
		"veo3.1-fast": frame,
		"wan3.0-reference-to-video": frame,
		"wan3.0-prime-reference-to-video": frame,
		"vidu-q4": ["unknown", "Poyo.ai's example output for this model names no file", 11],
	});
	// Its row schema keeps Kling 4.0 pending (R).
	expect(keys["kling-4.0"]?.[0]).toBe("pending");
	expect(keys["kling-4.0"]?.[1]).toContain("schema uses oneOf in allOf");
	expect(Object.keys(keys)).toHaveLength(25);
});

test("catalog:coverage regenerates the inventory at 1,950", () => {
	expect(result.tagBlocking).toBe(1950);
	const inventory = readFileSync(inventoryPath, "utf8");
	expect(renderInventory(inventory, result.items)).toBe(inventory);
	expect(inventory).toContain("**Tag-blocking count: 1950.**");
});

test("the spec marks G8b delivered and records G8d after it", () => {
	const spec = readFileSync(new URL("../../docs/SPEC-catalog-engine.md", import.meta.url), "utf8");
	expect(spec).toContain("| G8b Poyo.ai image references | **Delivered.**");
	expect(spec.indexOf("| G8b Poyo.ai image references")).toBeLessThan(
		spec.indexOf("| G8d Poyo.ai local reference images"),
	);
});
