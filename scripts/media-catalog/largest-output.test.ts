import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { poyoQueueRows as queueRows } from "../../src/lib/shared/media-catalog/image-queue";
import {
	largestOffered,
	tierField,
	tierRank,
	verifiedCell,
} from "../../src/lib/shared/media-catalog/largest-output";
import type { QueueField } from "../../src/lib/shared/media-catalog/queue-row";
import { deriveRows } from "./derive";
import { pickerRows } from "./picker";
import { imageContractsPath, queueProjection, videoQueuePath } from "./queue";
import { shippedRow, startLargest } from "./queue-build";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const rows = deriveRows();
const built = queueProjection(rows);
const before = queueProjection(rows, false);
const id = ({ key }: { key: { model: string; operation: string } }) =>
	`${key.model} ${key.operation}`;
const preselects = (fields: readonly QueueField[]) =>
	Object.fromEntries(
		fields
			.filter((item) => item.preselect !== undefined)
			.map((item) => [item.wire, item.preselect]),
	);
const videoOperations = [
	"text-to-video",
	"first-frame-to-video",
	"first-and-last-frame-to-video",
	"reference-to-video",
];
const isImage = (row: { key: { operation: string } }) =>
	!videoOperations.includes(row.key.operation);

/** Each image field whose default G16 changes, with the provider and composer values. */
const changedImage: Record<string, Record<string, [Json, Json]>> = {
	"flux-3-klein text-to-image": { resolution: ["1K", "4K"] },
	"flux-3-klein-edit reference-image-edit": { resolution: ["1K", "4K"] },
	"flux-3.1-image text-to-image": { resolution: ["1K", "4K"] },
	"flux-3.1-image reference-image-edit": { resolution: ["1K", "4K"] },
	"flux-3.1-image-fast text-to-image": { resolution: ["1K", "4K"] },
	"flux-3.1-image-fast reference-image-edit": { resolution: ["1K", "4K"] },
	"gpt-image-1.5 text-to-image": { size: ["1024x1024", "1024x1536"] },
	"gpt-image-1.5 reference-image-edit": { size: ["1024x1024", "1024x1536"] },
	"gpt-image-1.5-edit reference-image-edit": { size: ["1024x1024", "1024x1536"] },
	"gpt-image-2 text-to-image": { resolution: ["1K", "4K"], size: ["auto", "16:9"] },
	"gpt-image-2-edit reference-image-edit": { resolution: ["1K", "4K"], size: ["auto", "16:9"] },
	"gpt-image-2.5-fixed text-to-image": { resolution: ["1K", "4K"] },
	"gpt-image-2.5-flare text-to-image": { resolution: ["1K", "4K"] },
	"gpt-image-2.5-sunburst text-to-image": { resolution: ["1K", "4K"] },
	"gpt-image-2.6-flare text-to-image": { resolution: ["1K", "4K"] },
	"gpt-image-2.6-sunburst text-to-image": { resolution: ["1K", "4K"] },
	"grok-imagine-image-2.0 text-to-image": { resolution: ["1K", "2K"] },
	"grok-imagine-image-2.0 reference-image-edit": { resolution: ["1K", "2K"] },
	"grok-imagine-image-quality text-to-image": { resolution: ["1K", "2K"] },
	"grok-imagine-image-quality reference-image-edit": { resolution: ["1K", "2K"] },
	"ideogram-v4.5 text-to-image": { size: ["1:1 HD", "2048x2048"] },
	"kling-4.0-image text-to-image": { resolution: ["2K", "8K"], size: ["auto", "1:1"] },
	"kling-4.0-image reference-image-edit": { resolution: ["2K", "8K"], size: ["auto", "1:1"] },
	// S9 gives the series the same resolution and size, so G16 starts it at 8K 1:1 too.
	"kling-4.0-image sequential-image-set": { resolution: ["2K", "8K"], size: ["auto", "1:1"] },
	"kling-o1-image-edit reference-image-edit": { resolution: ["1K", "2K"] },
	"kling-o3-image text-to-image": { resolution: ["1K", "4K"] },
	"kling-o3-image-edit reference-image-edit": { resolution: ["1K", "4K"] },
	"mai-image-2.6 text-to-image": { resolution: ["1K", "2K"] },
	"mai-image-2.6-flash text-to-image": { resolution: ["1K", "2K"] },
	"mai-image-2.7 text-to-image": { resolution: ["1K", "2K"] },
	"mai-image-2.7 reference-image-edit": { resolution: ["1K", "2K"] },
	"mai-image-2.7-flash text-to-image": { resolution: ["1K", "2K"] },
	"mai-image-2.7-flash reference-image-edit": { resolution: ["1K", "2K"] },
	"minimax-h3-image text-to-image": { resolution: ["2K", "4K"] },
	"minimax-h3-image reference-image-edit": { resolution: ["2K", "4K"] },
	"nano-banana-2 text-to-image": { resolution: ["1K", "4K"] },
	"nano-banana-2-edit reference-image-edit": { resolution: ["1K", "4K"] },
	// Nano Banana 3 queues on its docs page (2026-12-10); its 8K is held, so 4K is its largest.
	"nano-banana-3 text-to-image": { resolution: ["1K", "4K"] },
	"nano-banana-3 reference-image-edit": { resolution: ["1K", "4K"] },
	"nano-banana-pro text-to-image": { resolution: ["1K", "4K"] },
	"nano-banana-pro-edit reference-image-edit": { resolution: ["1K", "4K"] },
	"qwen-image-2.1 text-to-image": { resolution: ["1K", "2K"] },
	"seedream-4 text-to-image": { resolution: ["2K", "4K"] },
	"seedream-4-edit reference-image-edit": { resolution: ["2K", "4K"] },
	"seedream-4.5 text-to-image": { size: ["1:1", "4K"] },
	"seedream-4.5-edit reference-image-edit": { size: ["1:1", "4K"] },
	"seedream-5.0-flash text-to-image": { resolution: ["1K", "2K"] },
	"seedream-5.0-lite text-to-image": { size: ["1:1", "3K"] },
	"seedream-5.0-lite-edit reference-image-edit": { size: ["1:1", "3K"] },
	// Seedream 5.0 Pro queues on its model page, starting on its larger tier.
	"seedream-5.0-pro text-to-image": { resolution: ["1K", "2K"] },
	"seedream-5.0-pro-edit reference-image-edit": { resolution: ["1K", "2K"] },
};

/** Image operations that keep the provider default under G16. */
const unchangedImage: Record<string, string> = {
	"bria-rmbg-3.0 image-background-removal": "no tier",
	"poyo-ai/image-translator image-translation": "no tier",
	"flux-dev text-to-image": "no tier",
	"flux-dev reference-image-edit": "no tier",
	"flux-schnell text-to-image": "no tier",
	"muse-image-2 text-to-image": "already at the largest tier (2K)",
	"muse-image-2 reference-image-edit": "already at the largest tier (2K)",
	"wan-2.7-image text-to-image": "already at the largest preset (1024x1024)",
	"wan-2.7-image reference-image-edit": "already at the largest preset (1024x1024)",
	"wan-2.7-image-pro text-to-image": "already at the largest preset (1024x1024)",
	"wan-2.7-image-pro reference-image-edit": "already at the largest preset (1024x1024)",
	"mai-image-2.6 reference-image-edit": "no tier: size is ignored when image_urls is provided",
	"mai-image-2.6-flash reference-image-edit":
		"no tier: size is ignored when image_urls is provided",
	"gpt-4o-image text-to-image": "ratio only",
	"gpt-4o-image reference-image-edit": "ratio only",
	"gpt-4o-image-edit reference-image-edit": "ratio only",
	"recraft-v4.1 text-to-image": "ratio only",
	"recraft-v4.1-flash text-to-image": "ratio only",
	"recraft-v4.1-pro text-to-image": "ratio only",
	"gpt-image-2.6-fixed text-to-image": "ratio only: resolution is never offered (question 7)",
	"ideogram-v4.5-edit reference-image-edit": "larger only through Custom",
	"ideogram-v4.6 text-to-image": "larger only through Custom",
	"ideogram-v4.6-edit reference-image-edit": "larger only through Custom",
	"ideogram-v4.6-edit localized-mask-image-edit": "automatic size only",
};

/** The video rows whose start G16 moves (plan §1). */
const changedVideo: Record<string, Record<string, [Json, Json]>> = {
	"hailuo-2.3 text-to-video": { resolution: ["768p", "1080p"] },
	"kling-4.0 text-to-video": { resolution: ["720p", "1080p"] },
	"flux-3-max/text-to-video text-to-video": { resolution: ["720p", "1080p"] },
	"flux-3/text-to-video text-to-video": { resolution: ["720p", "1080p"] },
	"flux-3.1-fast/text-to-video text-to-video": {
		aspect_ratio: ["21:9", "4:3"],
		resolution: ["720p", "1080p"],
	},
	"flux-3.1/image-to-video first-frame-to-video": {
		aspect_ratio: ["21:9", "4:3"],
		resolution: ["720p", "1080p"],
	},
	"flux-3.1/reference-to-video reference-to-video": {
		aspect_ratio: ["21:9", "4:3"],
		resolution: ["720p", "1080p"],
	},
	"flux-3.1/text-to-video text-to-video": {
		aspect_ratio: ["21:9", "4:3"],
		resolution: ["720p", "1080p"],
	},
	"gemini-omni-1.1-flash text-to-video": { resolution: ["720p", "1080p"] },
	"gemini-omni-1.1-flash first-frame-to-video": { resolution: ["720p", "1080p"] },
	"gemini-omni-1.1-flash first-and-last-frame-to-video": { resolution: ["720p", "1080p"] },
	"gemini-omni-1.2-flash text-to-video": { resolution: ["720p", "1080p"] },
	"gemini-omni-1.2-flash first-frame-to-video": { resolution: ["720p", "1080p"] },
	"gemini-omni-1.2-flash first-and-last-frame-to-video": { resolution: ["720p", "1080p"] },
	"grok-imagine-video-1.5 text-to-video": { resolution: ["720p", "1080p"] },
	// G8b inherits G16: H3 Max's reference mode starts on 1080p, at the offered ratio closest to 21:9.
	"h3-max reference-to-video": { aspect_ratio: ["21:9", "16:9"], resolution: ["768p", "1080p"] },
	"seedance-2-fast reference-to-video": { resolution: ["480p", "720p"] },
	"gemini-omni-1.1-flash reference-to-video": { resolution: ["720p", "1080p"] },
	"gemini-omni-1.2-flash reference-to-video": { resolution: ["720p", "1080p"] },
	"wan2.7-reference-to-video reference-to-video": { resolution: ["720p", "1080p"] },
	"h3-max-turbo text-to-video": { aspect_ratio: ["21:9", "16:9"], resolution: ["768p", "1080p"] },
	"pixverse-v6-max text-to-video": { resolution: ["540p", "1080p"] },
	"pixverse-v6-max first-frame-to-video": { resolution: ["540p", "720p"] },
	"pixverse-v7 text-to-video": { resolution: ["720p", "1080p"] },
	"pixverse-v7 reference-to-video": { resolution: ["720p", "1080p"] },
	"seedance-2 text-to-video": { resolution: ["480p", "1080p"] },
	"seedance-2 first-frame-to-video": { resolution: ["480p", "720p"] },
	"seedance-2 first-and-last-frame-to-video": { resolution: ["480p", "1080p"] },
	"seedance-2-fast text-to-video": { resolution: ["480p", "720p"] },
	"seedance-2-fast first-frame-to-video": { resolution: ["480p", "720p"] },
	"seedance-2-fast first-and-last-frame-to-video": { resolution: ["480p", "720p"] },
	"seedance-2.5 text-to-video": { aspect_ratio: ["21:9", "16:9"], resolution: ["480p", "1080p"] },
	"seedance-2.5 first-frame-to-video": { resolution: ["480p", "720p"] },
	"seedance-2.5 first-and-last-frame-to-video": { resolution: ["480p", "720p"] },
	// Runway's and BytePlus' pages queue their reference modes (2026-12-10).
	"seedance-2 reference-to-video": { resolution: ["480p", "1080p"] },
	"seedance-2.5 reference-to-video": { resolution: ["480p", "720p"] },
	"veo3.1-lite text-to-video": { resolution: ["720p", "1080p"] },
	// Their WebM example holds lifted on documentation (2026-12-10); 4k is held on each.
	"omni-flash text-to-video": { resolution: ["720p", "1080p"] },
	"veo3.1-fast-official first-and-last-frame-to-video": { resolution: ["720p", "1080p"] },
	"veo3.1-fast-official reference-to-video": { resolution: ["720p", "1080p"] },
	"veo3.1-quality-official first-and-last-frame-to-video": { resolution: ["720p", "1080p"] },
	"veo3.1-quality-official reference-to-video": { resolution: ["720p", "1080p"] },
	"veo3.1-fast-official text-to-video": { resolution: ["720p", "1080p"] },
	"veo3.1-quality-official text-to-video": { resolution: ["720p", "1080p"] },
	"wan2.5-text-to-video text-to-video": { aspect_ratio: ["832*480", "1920*1080"] },
	"wan2.6-text-to-video text-to-video": { resolution: ["720p", "1080p"] },
	"wan2.7-text-to-video text-to-video": { resolution: ["720p", "1080p"] },
	"wan3.0-prime-reference-to-video reference-to-video": { resolution: ["720p", "1080p"] },
	"wan3.0-reference-to-video reference-to-video": { resolution: ["720p", "1080p"] },
	"wan3.0-prime-text-to-video text-to-video": { resolution: ["720p", "1080p"] },
	"wan3.0-text-to-video text-to-video": { resolution: ["720p", "1080p"] },
};

/** The 67 video rows G16 leaves, with the reason (plan §1). */
const unchangedVideo: Record<string, string> = {
	"kling-4.5-preview text-to-video": "already on 1080p at 16:9",
	"kling-4.5-preview first-frame-to-video": "only 480p covers the whole input range",
	"kling-4.5-preview first-and-last-frame-to-video": "only 480p covers the whole input range",
	"kling-4.0 reference-to-video": "explicitly starts at 1080p 16:9",
	"kling-4.0 first-frame-to-video": "720p is the only qualified tier",
	"kling-4.0 first-and-last-frame-to-video": "720p is the only qualified tier",
	...Object.fromEntries(
		["happywan", "happywan-prime"].flatMap((model) =>
			[
				"text-to-video",
				"first-frame-to-video",
				"first-and-last-frame-to-video",
				"reference-to-video",
			].map((operation) => [`${model} ${operation}`, "already at the documented 1080p default"]),
		),
	),
	"grok-imagine-video-1.5 first-frame-to-video": "its preselected 720p is already qualified",
	"happy-horse first-frame-to-video": "720p is the only qualified tier",
	"happy-horse-1.1 first-frame-to-video": "720p is the only qualified tier",
	// Its WebM example hold lifted on documentation (2026-12-10). Its 1080p takes 8 s only, and
	// G16 keeps every other option's default, so its 4 s start keeps 720p.
	"veo3.1-lite-official text-to-video": "1080p refuses its default duration",
	// G8b: Grok's reference mode offers 720p at most, and Happy Horse and 1.1 already start at 1080p.
	"grok-imagine-video-1.5 reference-to-video": "already on its largest offered tier",
	"happy-horse reference-to-video": "already on its largest offered tier",
	"happy-horse-1.1 reference-to-video": "already on its largest offered tier",
	// Kling 4.0 Flash sends its one 720p fixed, and Seedance 2.5 Flash stops at 720p.
	"kling-4.0-flash reference-to-video": "already on its largest offered tier",
	"seedance-2.5-flash reference-to-video": "already on its largest offered tier",
	"flux-3-max/image-to-video first-frame-to-video": "1080p is held or not offered",
	"flux-3-max/image-to-video first-and-last-frame-to-video": "1080p is held or not offered",
	"flux-3/first-last-frame-to-video first-and-last-frame-to-video": "1080p is held or not offered",
	"flux-3/image-to-video first-frame-to-video": "1080p is held or not offered",
	"h3-max first-frame-to-video": "1080p is held or not offered",
	"h3-max first-and-last-frame-to-video": "1080p is held or not offered",
	"h3-max-turbo first-frame-to-video": "1080p is held or not offered",
	"h3-max-turbo first-and-last-frame-to-video": "1080p is held or not offered",
	"happy-horse text-to-video": "already at its highest tier that is not held",
	"happy-horse-1.1 text-to-video": "already at its highest tier that is not held",
	"kling-4.0-flash text-to-video": "already at its highest tier that is not held",
	"kling-4.0-flash first-frame-to-video": "its one tier is sent fixed",
	"ltx-2.5-fast text-to-video": "already at its highest tier that is not held",
	"ltx-2.5-fast first-frame-to-video": "1080p is held or not offered",
	"ltx-2.5-fast first-and-last-frame-to-video": "1080p is held or not offered",
	"ltx-2.5-pro text-to-video": "already at its highest tier that is not held",
	"ltx-2.5-pro first-frame-to-video": "1080p is held or not offered",
	"ltx-2.5-pro first-and-last-frame-to-video": "1080p is held or not offered",
	"hailuo-2.3 first-frame-to-video": "1080p is held or not offered",
	"kling-2.1/standard first-frame-to-video": "the model fixes its tier",
	"kling-2.5-turbo-pro text-to-video": "no tier",
	"kling-2.6 text-to-video": "no tier",
	// Kling 3.0's and 3.0 Turbo's text rows queue on their model pages (2026-12-10) with no tier
	// field, and MAGI-2's offers only 1080p.
	"kling-3.0-turbo/pro text-to-video": "no tier",
	"kling-3.0-turbo/standard first-frame-to-video": "the model fixes its tier",
	"kling-3.0-turbo/standard text-to-video": "no tier",
	"kling-3.0/pro text-to-video": "no tier",
	"kling-3.0/standard first-and-last-frame-to-video": "the model fixes its tier",
	"kling-3.0/standard text-to-video": "no tier",
	"muse-video-2 first-frame-to-video": "its only tier is fixed at 720p",
	"muse-video-2 reference-to-video": "its only tier is fixed at 720p",
	"muse-video-2 text-to-video": "720p is the only tier",
	"pixverse-v7 first-frame-to-video": "720p is the largest tier with a starting-frame shape bound",
	"magi-2 reference-to-video": "its one tier is sent fixed",
	"magi-2 text-to-video": "already on its largest offered tier",
	// Host documentation's frame sizes queue these text rows (2026-12-10) with no tier field, and
	// Seedance 2.0 Mini's reference mode already starts on 720p.
	"hailuo-02 text-to-video": "no tier",
	"kling-o3/pro text-to-video": "no tier",
	"kling-o3/standard first-frame-to-video": "the model fixes its tier",
	"kling-o3/standard first-and-last-frame-to-video": "the model fixes its tier",
	"kling-o3/standard text-to-video": "no tier",
	"seedance-2-mini reference-to-video": "already on its largest offered tier",
	"runway-gen-4.5 text-to-video": "no tier",
	"runway-gen-4.5 reference-to-video": "no tier",
	"seedance-1.0-pro text-to-video": "already at its highest tier that is not held",
	"seedance-2-mini text-to-video": "already at its highest tier that is not held",
	"seedance-2-mini first-frame-to-video": "1080p is held or not offered",
	"seedance-2-mini first-and-last-frame-to-video": "1080p is held or not offered",
	"seedance-2.5-flash text-to-video": "already at its highest tier that is not held",
	"seedance-2.6 text-to-video": "720p is the largest tier with supported output",
	"seedance-2.5-flash first-frame-to-video": "1080p is held or not offered",
	"seedance-2.5-flash first-and-last-frame-to-video": "1080p is held or not offered",
	"wan2.2-text-to-video-fast text-to-video": "already on its largest offered tier",
	"wan2.7-image-to-video first-frame-to-video": "1080p is held or not offered",
	"wan2.7-image-to-video first-and-last-frame-to-video": "1080p is held or not offered",
	"wan3.0-image-to-video first-frame-to-video": "1080p is held or not offered",
	"wan3.0-image-to-video first-and-last-frame-to-video": "1080p is held or not offered",
	"wan3.0-prime-image-to-video first-frame-to-video": "1080p is held or not offered",
	"wan3.0-prime-image-to-video first-and-last-frame-to-video": "1080p is held or not offered",
};

/** Every row whose start G16 moves. */
const changed = { ...changedImage, ...changedVideo };

const image = built.rows.filter(isImage);
const imageBefore = before.rows.filter(isImage);

describe("G16 T3: image rows start on their largest verifiable tier", () => {
	test("only the listed image defaults change and each moves to the expected value", () => {
		expect(image).toHaveLength(75);
		expect(Object.keys(changedImage)).toHaveLength(51);
		expect(Object.keys(unchangedImage)).toHaveLength(24);
		for (const row of image) {
			const was = imageBefore.find((other) => id(other) === id(row));
			const now = preselects(row.fields);
			const then = preselects(was?.fields ?? []);
			const moved = Object.fromEntries(
				Object.keys(now)
					.filter((wire) => now[wire] !== then[wire])
					.map((wire) => [wire, [then[wire], now[wire]]]),
			);
			if (Object.hasOwn(changedImage, id(row)))
				expect([id(row), moved]).toEqual([id(row), changedImage[id(row)]]);
			else
				expect([id(row), moved, Object.hasOwn(unchangedImage, id(row))]).toEqual([
					id(row),
					{},
					true,
				]);
		}
	});

	test("no offered, unrefused, verifiable tier ranks above any preselect, and each validates", () => {
		// queueProjection keeps a row only when its preselected request validates.
		for (const entry of built.rows) {
			const row = shippedRow(entry);
			const tier = tierField(row.fields);
			if (!tier) continue;
			const start = preselects(row.fields.filter((item) => !item.optional)) as Record<string, Json>;
			const [best] = largestOffered({ ...row, cells: undefined }, start, (options) =>
				verifiedCell(row, options),
			);
			if (!best || isImage(row) === false) continue;
			expect([id(row), tierRank(best[tier.wire])?.rank]).toEqual([
				id(row),
				tierRank(start[tier.wire])?.rank,
			]);
			expect(verifiedCell(row, start)).toBe(true);
		}
	});

	test("a candidate whose request fails validation falls back to the next", () => {
		const fields: QueueField[] = [
			{ wire: "resolution", kind: "enum", values: ["1K", "2K", "4K"], preselect: "1K" },
			{ wire: "size", kind: "enum", values: ["auto", "1:1"], preselect: "auto" },
		];
		startLargest(fields, [], {}, () => fields[0].preselect !== "4K");
		expect(preselects(fields)).toEqual({ resolution: "2K", size: "auto" });
		startLargest(fields, [], {}, () => false);
		expect(preselects(fields)).toEqual({ resolution: "2K", size: "auto" });
	});

	test("gpt-image-1.5's tie goes to schema order: 1024x1536", () => {
		for (const key of ["gpt-image-1.5 text-to-image", "gpt-image-1.5 reference-image-edit"])
			expect(preselects(image.find((row) => id(row) === key)?.fields ?? []).size).toBe("1024x1536");
	});

	test("the queue, pending and picker row sets, the rate keys and price bases are unchanged", () => {
		expect(built.rows.map(id)).toEqual(before.rows.map(id));
		expect(built.pending).toEqual(before.pending);
		for (const [index, row] of built.rows.entries())
			expect([row.rateKey, row.basis]).toEqual([
				before.rows[index].rateKey,
				before.rows[index].basis,
			]);
		expect(pickerRows(rows).length).toBeGreaterThan(0);
	});

	test("only Kling 4.0 images and C2 carry verified settings on resolution", () => {
		const shipped = queueRows as unknown as {
			key: { model: string; operation: string };
			fields: (QueueField & { verified?: unknown })[];
		}[];
		const mapped = shipped.flatMap((row) =>
			row.fields.filter((item) => item.verified).map((item) => [id(row), item.wire, item.verified]),
		);
		expect(mapped).toEqual([
			["kling-4.0-image text-to-image", "resolution", { "8K": { size: ["1:1"] } }],
			["kling-4.0-image reference-image-edit", "resolution", { "8K": { size: ["1:1"] } }],
			["kling-4.0-image sequential-image-set", "resolution", { "8K": { size: ["1:1"] } }],
		]);
		const server = JSON.parse(readFileSync(videoQueuePath, "utf8")) as {
			rows: { key: { model: string; operation: string }; fields: QueueField[] }[];
		};
		expect(
			server.rows.flatMap((row) =>
				row.fields
					.filter((item) => item.verified)
					.map((item) => [id(row), item.wire, item.verified]),
			),
		).toEqual([
			[
				"seedance-2.5 text-to-video",
				"resolution",
				{ "1080p": { aspect_ratio: ["16:9"], duration: [4], generate_audio: [false] } },
			],
		]);
		for (const row of shipped.filter((row) => row.key.model === "kling-4.0-image")) {
			// The ranking and the shipped row read the same map: the default is a cell it accepts,
			// and 8K at auto is not one.
			expect(verifiedCell(row, preselects(row.fields))).toBe(true);
			expect(verifiedCell(row, { resolution: "8K", size: "auto" })).toBe(false);
		}
	});

	test("the image verified map sits outside the contract digest", () => {
		const contracts = JSON.parse(readFileSync(imageContractsPath, "utf8")) as Record<
			string,
			string
		>;
		for (const row of image.filter((row) => row.key.model === "kling-4.0-image")) {
			const shipped = shippedRow(row);
			expect(shipped.fields.find((item) => item.wire === "resolution")?.verified).toBeDefined();
			expect(row.fields.some((item) => "verified" in item)).toBe(false);
			expect(contracts[id(row)]).toBe(row.contract);
		}
	});

	test("exactly the changed rows change their contract digest; every other digest is unchanged", () => {
		const contracts = JSON.parse(readFileSync(imageContractsPath, "utf8")) as Record<
			string,
			string
		>;
		const server = JSON.parse(readFileSync(videoQueuePath, "utf8")) as {
			rows: { key: { model: string; operation: string }; contract: string }[];
		};
		const committed = new Map([
			...Object.entries(contracts),
			...server.rows.map((row) => [id(row), row.contract] as const),
		]);
		const moved = before.rows
			.filter((row) => committed.get(id(row)) !== row.contract)
			.map(id)
			.sort();
		expect(moved).toEqual(Object.keys(changed).sort());
	});
});

const video = built.rows.filter((row) => !isImage(row));
const videoBefore = before.rows.filter((row) => !isImage(row));

describe("G16 T4: video rows start on their largest offered tier", () => {
	// Seedance 1.5 Pro's three rows, which moved from 480p to 1080p, left at its retirement (31c3c39).
	// Veo 3.1 Fast's and Quality's text rows, which moved from 720p to 1080p, and their first and last
	// frames, which stayed, left at theirs (2026-12-10).
	test("only the listed video rows move to their new defaults", () => {
		expect(video).toHaveLength(131);
		expect(Object.keys(changedVideo)).toHaveLength(51);
		expect(Object.keys(unchangedVideo)).toHaveLength(80);
		for (const row of video) {
			const was = videoBefore.find((other) => id(other) === id(row));
			const now = preselects(row.fields);
			const then = preselects(was?.fields ?? []);
			const moved = Object.fromEntries(
				Object.keys(now)
					.filter((wire) => now[wire] !== then[wire])
					.map((wire) => [wire, [then[wire], now[wire]]]),
			);
			if (Object.hasOwn(changedVideo, id(row)))
				expect([id(row), moved]).toEqual([id(row), changedVideo[id(row)]]);
			else
				expect([id(row), moved, Object.hasOwn(unchangedVideo, id(row))]).toEqual([
					id(row),
					{},
					true,
				]);
		}
	});

	test("each video start is an offered cell at its largest offered tier, never a held one", () => {
		for (const row of video) {
			const tier = tierField(row.fields);
			if (!row.cells?.fields.length || !tier) continue;
			const start = preselects(row.fields) as Record<string, Json>;
			const cell = { ...row.fixed, ...start };
			const same = (a: Record<string, unknown>) =>
				row.cells?.fields.every(
					(wire) => String(a[wire]).toLowerCase() === String(cell[wire]).toLowerCase(),
				);
			expect([id(row), row.cells.offered.some(same)]).toEqual([id(row), true]);
			expect([id(row), row.cells.held.some(({ cell: held }) => same(held))]).toEqual([
				id(row),
				false,
			]);
			const offered = row.cells.offered
				.map((offer) => tierRank(offer[tier.wire])?.rank ?? 0)
				.reduce((most, rank) => Math.max(most, rank), 0);
			// Its 1080p refuses the default 4 s (reviewed rule: "supports 8 seconds only"), which G16
			// keeps, so it starts one tier lower.
			if (id(row) === "veo3.1-lite-official text-to-video") {
				expect([start.resolution, start.duration]).toEqual(["720p", 4]);
				continue;
			}
			expect([id(row), tierRank(start[tier.wire])?.rank]).toEqual([id(row), offered]);
		}
	});

	test("no input-following frame key starts at 1080p; seedance-2-fast stays within 480p and 720p", () => {
		for (const row of video.filter((entry) => entry.following))
			expect([id(row), preselects(row.fields).resolution]).not.toEqual([id(row), "1080p"]);
		for (const row of video.filter(({ key }) => key.model === "seedance-2-fast"))
			expect(["480p", "720p"]).toContain(preselects(row.fields).resolution as string);
	});

	test("seedance-2's first and last frames start at 1080p and 1:1", () => {
		const flf = video.find((row) => id(row) === "seedance-2 first-and-last-frame-to-video");
		expect(preselects(flf?.fields ?? [])).toMatchObject({
			resolution: "1080p",
			aspect_ratio: "1:1",
		});
	});

	test("a frame key with no tier field keeps its starting cell", () => {
		// kling-4.0-flash's starting frame sends its one tier fixed, so G8's start stands.
		const key = "kling-4.0-flash first-frame-to-video";
		const now = video.find((row) => id(row) === key);
		const then = videoBefore.find((row) => id(row) === key);
		expect(now && tierField(now.fields)).toBeUndefined();
		expect(now?.fixed).toEqual({ resolution: "720p" });
		expect(now?.fields).toEqual(then?.fields);
	});
});
