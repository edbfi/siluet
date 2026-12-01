// G8 T8: every Poyo.ai frame key by name. 36 queue (H3 Max's two verified, 34 contract-covered)
// and 54 stay Review-only, each with the reason the plan gives it; the inventory regenerates at
// 1,831.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { videoQualifiedClasses } from "../../src/lib/shared/media-catalog/eligibility";
import { isFrameOperation } from "../../src/lib/shared/media-catalog/frame-roles";
import { coverage, inventoryPath, renderInventory } from "./coverage";
import { deriveRows } from "./derive";
import { countingBlockers, holdSentences, holds, videoCells } from "./holds";
import { frameRefusal } from "./queue-build";

const rows = deriveRows();
const result = coverage({ rows });
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};
const ff = "first-frame-to-video" as const;
const flf = "first-and-last-frame-to-video" as const;
const both = (model: string) => [`${model} ${ff}`, `${model} ${flf}`];
const keyItem = (model: string, operation: string) =>
	result.items.find((item) => item.model === model && item.operation === operation && !item.option);

const queueing = [
	...both("flux-3-max/image-to-video"),
	`flux-3/first-last-frame-to-video ${flf}`,
	`flux-3/image-to-video ${ff}`,
	...both("gemini-omni-1.1-flash"),
	...both("gemini-omni-1.2-flash"),
	...both("h3-max-turbo"),
	`kling-4.0-flash ${ff}`,
	...both("ltx-2.5-fast"),
	...both("ltx-2.5-pro"),
	`pixverse-v6-max ${ff}`,
	...both("seedance-1.5-pro"),
	...both("seedance-2"),
	...both("seedance-2-fast"),
	...both("seedance-2-mini"),
	...both("seedance-2.5-flash"),
	`veo3.1-fast ${flf}`,
	`veo3.1-quality ${flf}`,
	...both("wan2.7-image-to-video"),
	...both("wan3.0-image-to-video"),
	...both("wan3.0-prime-image-to-video"),
];

/** The 54 Review-only keys by the reason the plan gives each. */
const reviewOnly = {
	// Poyo.ai's example output is WebM (question 11).
	webm: [
		`omni-flash ${ff}`,
		...both("veo3.1-fast-official"),
		...both("veo3.1-lite-official"),
		...both("veo3.1-quality-official"),
	],
	// "Frame mode: first image is the start frame" binds two images, not one (question 11).
	veoFirstFrame: [`veo3.1-fast ${ff}`, `veo3.1-quality ${ff}`],
	// Its schema keeps the row pending.
	schema: both("kling-4.0"),
	// Framing follows the image, but no tier is an `Np` tier with a shape bound (question 11).
	noTier: [
		...both("hailuo-03"),
		...both("kling-3.0/4K"),
		...both("kling-3.0/pro"),
		...both("kling-3.0/standard"),
	],
	// Its frame mode sends `auto`, which no source quotes as following the frame (ruling 4).
	autoNotQuoted: both("seedance-2.5"),
	// No source documents a frame for its image mode (question 11).
	noFrame: [
		`grok-imagine ${ff}`,
		`grok-imagine-video-1.5 ${ff}`,
		`happy-horse ${ff}`,
		`happy-horse-1.1 ${ff}`,
		`vidu-q4 ${ff}`,
		`hailuo-2.3 ${ff}`,
		`runway-gen-4.5 ${ff}`,
		`seedance-1.0-pro ${ff}`,
		`wan2.5-image-to-video ${ff}`,
		`wan2.6-image-to-video ${ff}`,
		...both("hailuo-02"),
		...both("kling-2.1/pro"),
		`kling-2.1/standard ${ff}`,
		...both("kling-2.5-turbo-pro"),
		...both("kling-2.6"),
		`kling-3.0-turbo/pro ${ff}`,
		`kling-3.0-turbo/standard ${ff}`,
		...both("kling-o3/4K"),
		...both("kling-o3/pro"),
		...both("kling-o3/standard"),
	],
	// Poyo.ai documents no maximum duration for Save.
	noSave: [...both("hailuo-02-pro"), `wan2.2-image-to-video-fast ${ff}`],
	// Its `cfg_scale` is a number, a class no representative qualifies (question 3).
	number: [...both("kling-1.6/pro"), `kling-1.6/standard ${ff}`],
};
const split = (key: string) => {
	const [model, operation] = key.split(" ");
	return [model, operation as typeof ff | typeof flf] as const;
};

describe("every Poyo.ai frame key by name", () => {
	test("90 frame keys: 36 queue and 54 stay Review-only", () => {
		const frameKeys = rows.flatMap((candidate) =>
			candidate.operations
				.filter(isFrameOperation)
				.map((operation) => `${candidate.model} ${operation}`),
		);
		expect(frameKeys).toHaveLength(90);
		const held = Object.values(reviewOnly).flat();
		expect(queueing).toHaveLength(34);
		expect(held).toHaveLength(54);
		expect([...queueing, ...both("h3-max"), ...held].sort()).toEqual(frameKeys.sort());
		expect(
			Object.fromEntries(Object.entries(reviewOnly).map(([name, keys]) => [name, keys.length])),
		).toEqual({
			webm: 7,
			veoFirstFrame: 2,
			schema: 2,
			noTier: 8,
			autoNotQuoted: 2,
			noFrame: 27,
			noSave: 3,
			number: 3,
		});
	});

	test("the 36 that queue: H3 Max verified, the rest contract-covered", () => {
		for (const key of both("h3-max")) expect(keyItem(...split(key))?.state).toBe("verified");
		for (const key of queueing)
			expect([key, keyItem(...split(key))?.state]).toEqual([key, "contract-covered"]);
	});

	test("the 54 Review-only keys, each with its reason", () => {
		const frame = (key: string) => holds(row(split(key)[0]), split(key)[1]);
		for (const key of reviewOnly.webm) {
			expect(frame(key).output).toBe(
				"Poyo.ai's example output for this model is WebM, which Gallery cannot save yet",
			);
			expect(keyItem(...split(key))).toMatchObject({ state: "unknown", question: 11 });
		}
		for (const key of reviewOnly.veoFirstFrame) {
			const [model, operation] = split(key);
			expect(frameRefusal(row(model), operation, videoQualifiedClasses())).toBe(
				"role not quoted: one image",
			);
			expect(keyItem(model, operation)).toMatchObject({ state: "unknown", question: 11 });
		}
		for (const key of reviewOnly.schema)
			expect(keyItem(...split(key))?.reason).toMatch(/schema uses oneOf in allOf/);
		for (const key of reviewOnly.noTier) {
			const [model, operation] = split(key);
			expect(frame(key).frame).toBe(holdSentences.frame);
			expect(videoCells(row(model), operation).offered).toEqual([]);
		}
		// Seedance 2.5: 480p and 720p at auto are unknown, 1080p and 4k are D6 codec cells.
		for (const key of reviewOnly.autoNotQuoted) {
			const [model, operation] = split(key);
			expect(frame(key).frame).toBe(holdSentences.frame);
			const { held } = videoCells(row(model), operation);
			expect(held.map(({ cell, state }) => [cell.resolution, state])).toEqual([
				["480p", "unknown"],
				["720p", "unknown"],
				["1080p", "pending"],
				["4k", "pending"],
			]);
		}
		for (const key of reviewOnly.noFrame) {
			expect(frame(key).frame).toBe(holdSentences.frame);
			expect(keyItem(...split(key))).toMatchObject({ state: "unknown", question: 11 });
		}
		for (const key of reviewOnly.noSave) expect(frame(key).save).toBe(holdSentences.save);
		for (const key of reviewOnly.number) {
			const [model, operation] = split(key);
			expect(countingBlockers(row(model), operation)).toContain("class not yet qualified: number");
			expect(keyItem(model, operation)?.state).toBe("pending");
		}
	});
});

test("catalog:coverage regenerates the inventory at 1,831", () => {
	expect(result.tagBlocking).toBe(1831);
	const inventory = readFileSync(inventoryPath, "utf8");
	expect(renderInventory(inventory, result.items)).toBe(inventory);
	expect(inventory).toContain("**Tag-blocking count: 1831.**");
});
