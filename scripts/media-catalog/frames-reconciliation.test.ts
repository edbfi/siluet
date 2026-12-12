// G8 T8: every Poyo.ai frame key by name. 34 queued (H3 Max's two verified, 32 contract-covered)
// and 60 stayed Review-only, each with the reason the plan gives it; the inventory regenerated at
// 1,831, and G8b's reconciliation holds the figure since. Since Veo 3.1 Fast and Quality retired
// (2026-12-10), 32 queue and 58 stay Review-only, and Flux 3.1's frame key, placed that day, makes 59. C1 queues three more.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isFrameOperation } from "../../src/lib/shared/media-catalog/frame-roles";
import { followingRecord } from "../../src/lib/shared/video-studio/frames";
import { coverage, inventoryPath, renderInventory } from "./coverage";
import { deriveRows } from "./derive";
import { narrowedDomain } from "./domains";
import { countingBlockers, holdSentences, holds, videoCells } from "./holds";

const rows = deriveRows();
const result = coverage({ rows });
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};
const option = (model: string, field: string) => {
	const found = row(model).options.find((candidate) => candidate.field === field);
	if (!found) throw new Error(`${model} ${field}`);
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
	`grok-imagine-video-1.5 ${ff}`,
	`happy-horse ${ff}`,
	`happy-horse-1.1 ${ff}`,
	`kling-4.0-flash ${ff}`,
	...both("ltx-2.5-fast"),
	...both("ltx-2.5-pro"),
	`pixverse-v6-max ${ff}`,
	...both("seedance-2"),
	...both("seedance-2-fast"),
	...both("seedance-2-mini"),
	...both("seedance-2.5-flash"),
	...both("wan2.7-image-to-video"),
	...both("wan3.0-image-to-video"),
	...both("wan3.0-prime-image-to-video"),
];

/** The 56 Review-only keys by the reason the plan gives each. */
const reviewOnly = {
	// Poyo.ai's example output is WebM, a hold Google's Veo 3.1 page lifts for every Veo 3.1 and Fast
	// operation (2026-12-10); Poyo.ai documents no frame size for them (question 11). Omni Flash's
	// and Lite's stay held: Google's statements cover their text to video alone.
	webm: [
		`omni-flash ${ff}`,
		...both("veo3.1-fast-official"),
		...both("veo3.1-lite-official"),
		...both("veo3.1-quality-official"),
	],
	// Its schema keeps the row pending.
	schema: both("kling-4.0"),
	// Framing follows the image, but no tier is an `Np` tier with a shape bound (question 11).
	noTier: [
		...both("hailuo-03"),
		...both("kling-3.0/4K"),
		...both("kling-3.0/pro"),
		...both("kling-3.0/standard"),
	],
	// Its frame mode sends `auto`, which Poyo.ai does not quote as following the frame (ruling 4).
	// BytePlus does for both frame modes (2026-12-10), so its frame hold lifts; its role notes keep it
	// Review-only.
	autoNotQuoted: both("seedance-2.5"),
	// No source documents a frame for its image mode (question 11).
	noFrame: [
		`grok-imagine ${ff}`,
		`hailuo-2.3 ${ff}`,
		`runway-gen-4.5 ${ff}`,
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
		// Added at 31c3c39.
		...both("magi-2"),
		// Listed by the docs index on 2026-12-10, then by catalog c7d4ccd.
		`flux-3.1/image-to-video ${ff}`,
	],
	c1: ["vidu-q4", "seedance-1.0-pro", "wan2.5-image-to-video", "wan2.6-image-to-video"].map(
		(model) => `${model} ${ff}`,
	),
	// Frame-held too, but its output_format container, a class no video representative qualifies,
	// and its 2–45 s in an anyOf keep it pending (31c3c39 review).
	unread: [...both("happywan"), ...both("happywan-prime")],
	// Poyo.ai documents no maximum duration for Save.
	noSave: [...both("hailuo-02-pro"), `wan2.2-image-to-video-fast ${ff}`],
	// Its `cfg_scale` is a number, a class no representative qualifies (question 3).
	number: [...both("kling-1.6/pro"), `kling-1.6/standard ${ff}`],
};
const split = (key: string) => {
	const [model, operation] = key.split(" ");
	return [model, operation as typeof ff | typeof flf] as const;
};

/** Seedance 1.5 Pro's frame keys, provider unsupported since its retirement (31c3c39). */
const retired = both("seedance-1.5-pro");
/** Veo 3.1 Fast's and Quality's, provider unsupported since their retirement (2026-12-10). */
const retiredVeo = [...both("veo3.1-fast"), ...both("veo3.1-quality")];

describe("every Poyo.ai frame key by name", () => {
	test("97 frame keys: 35 queue, 56 stay Review-only and 6 are retired", () => {
		const frameKeys = rows.flatMap((candidate) =>
			candidate.operations
				.filter(isFrameOperation)
				.map((operation) => `${candidate.model} ${operation}`),
		);
		expect(frameKeys).toHaveLength(97);
		const held = Object.values(reviewOnly).flat();
		expect(queueing).toHaveLength(33);
		expect(held).toHaveLength(56);
		expect([...queueing, ...both("h3-max"), ...held, ...retired, ...retiredVeo].sort()).toEqual(
			frameKeys.sort(),
		);
		expect(
			Object.fromEntries(Object.entries(reviewOnly).map(([name, keys]) => [name, keys.length])),
		).toEqual({
			webm: 7,
			schema: 2,
			noTier: 8,
			autoNotQuoted: 2,
			noFrame: 23,
			c1: 4,
			noSave: 3,
			unread: 4,
			number: 3,
		});
	});

	test("the 35 that queue: H3 Max verified, the rest contract-covered", () => {
		for (const key of both("h3-max")) expect(keyItem(...split(key))?.state).toBe("verified");
		for (const key of queueing)
			expect([key, keyItem(...split(key))?.state]).toEqual([key, "contract-covered"]);
	});

	test("Seedance 1.5 Pro's two frame keys are provider unsupported, with the retirement line", () => {
		for (const key of retired)
			expect(keyItem(...split(key))).toMatchObject({
				state: "unsupported",
				reason: "Poyo.ai retired seedance-1.5-pro, and its catalog no longer lists it",
			});
	});

	test("Veo 3.1 Fast's and Quality's four frame keys are provider unsupported, with the retirement line", () => {
		for (const key of retiredVeo) {
			expect(keyItem(...split(key))).toMatchObject({
				state: "unsupported",
				reason:
					"Poyo.ai retired veo3.1-fast and veo3.1-quality, and its catalog and docs no longer list them",
			});
			expect(keyItem(...split(key))?.evidence).toContain("line 19, observed 2026-12-11");
		}
	});

	test("the 56 Review-only keys, each with its reason", () => {
		const frame = (key: string) => holds(row(split(key)[0]), split(key)[1]);
		for (const key of reviewOnly.webm) {
			// Google's Veo page covers Lite's text alone, so Lite's frame keys keep their WebM hold.
			expect(frame(key).output).toBe(
				/^(omni-flash|veo3\.1-lite-official) /.test(key) ? holdSentences.output("webm") : undefined,
			);
			expect(frame(key).frame).toBe(holdSentences.frame);
			expect(keyItem(...split(key))).toMatchObject({ state: "unknown", question: 11 });
		}
		for (const key of reviewOnly.schema)
			expect(keyItem(...split(key))?.reason).toMatch(/schema uses oneOf in allOf/);
		for (const key of reviewOnly.noTier) {
			const [model, operation] = split(key);
			expect(frame(key).frame).toBe(holdSentences.frame);
			expect(videoCells(row(model), operation).offered).toEqual([]);
		}
		// Seedance 2.5 (ruling 4): its frame mode sends `auto`, and Poyo.ai does not quote `auto` as
		// following the frame. BytePlus does (2026-12-10), so its input-following record cites the
		// maker's pages: 480p and 720p at auto are offered, and 1080p and 4k are D6 codec cells. Its
		// role notes keep the key pending.
		for (const key of reviewOnly.autoNotQuoted) {
			const [model, operation] = split(key);
			expect(frame(key).frame).toBeUndefined();
			expect(narrowedDomain(row(model), option(model, "aspect_ratio"), operation).values).toEqual([
				"auto",
			]);
			expect(followingRecord(model, operation)?.autoSources).toHaveLength(2);
			const { offered, held } = videoCells(row(model), operation);
			expect(offered.map((cell) => cell.resolution)).toEqual(["480p", "720p"]);
			expect(held.map((entry) => [entry.cell.resolution, entry.state, entry.reason])).toEqual([
				["1080p", "pending", "D6 codec: 10-bit HEVC or HDR"],
				["4k", "pending", "D6 codec: 10-bit HEVC or HDR"],
			]);
			expect(keyItem(model, operation)).toMatchObject({ state: "pending", reason: "G8" });
		}
		for (const key of reviewOnly.noFrame) {
			expect(frame(key).frame).toBe(holdSentences.frame);
			expect(keyItem(...split(key))).toMatchObject({ state: "unknown", question: 11 });
		}
		for (const key of reviewOnly.noSave) {
			expect(frame(key).save).toBe(holdSentences.save);
			// Their frame size is undocumented too, and that hold names the key's state.
			expect(keyItem(...split(key))).toMatchObject({ state: "unknown", question: 11 });
		}
		for (const key of reviewOnly.unread) {
			const [model, operation] = split(key);
			expect(frame(key)).toEqual({ frame: holdSentences.frame, save: holdSentences.duration });
			expect(countingBlockers(row(model), operation)).toEqual([
				"duration uses anyOf",
				"class not yet qualified: output_format",
			]);
			expect(keyItem(model, operation)?.state).toBe("pending");
		}
		for (const key of reviewOnly.number) {
			const [model, operation] = split(key);
			expect(countingBlockers(row(model), operation)).toContain("class not yet qualified: number");
			expect(keyItem(model, operation)?.state).toBe("pending");
		}
	});
});

// G8 left the figure at 1,831; G8b's reconciliation (references-reconciliation.test.ts) holds it now.
test("catalog:coverage regenerates the inventory", () => {
	const inventory = readFileSync(inventoryPath, "utf8");
	expect(renderInventory(inventory, result)).toBe(inventory);
});
