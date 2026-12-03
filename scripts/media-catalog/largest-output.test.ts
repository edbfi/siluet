import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
	largestOffered,
	tierField,
	tierRank,
	verifiedCell,
} from "../../src/lib/shared/media-catalog/largest-output";
import type { QueueField } from "../../src/lib/shared/media-catalog/queue-row";
import { deriveRows } from "./derive";
import { pickerRows } from "./picker";
import { imageContractsPath, queuePath, queueProjection, videoQueuePath } from "./queue";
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
const videoOperations = ["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"];
const isImage = (row: { key: { operation: string } }) =>
	!videoOperations.includes(row.key.operation);

/** The 42 image rows whose start G16 moves: each moved field, from and to (plan §1). */
const changedImage: Record<string, Record<string, [Json, Json]>> = {
	"flux-3-klein text-to-image": { resolution: ["1K", "4K"] },
	"flux-3-klein-edit reference-image-edit": { resolution: ["1K", "4K"] },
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
};

/** The 20 image rows G16 leaves, with the reason (plan §1). */
const unchangedImage: Record<string, string> = {
	"bria-rmbg-3.0 image-background-removal": "no tier",
	"flux-dev text-to-image": "no tier",
	"flux-dev reference-image-edit": "no tier",
	"flux-schnell text-to-image": "no tier",
	"wan-2.7-image text-to-image": "no tier",
	"wan-2.7-image reference-image-edit": "no tier",
	"wan-2.7-image-pro text-to-image": "no tier",
	"wan-2.7-image-pro reference-image-edit": "no tier",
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
};

/** Every row whose start G16 moves. */
const changed = { ...changedImage };

const image = built.rows.filter(isImage);
const imageBefore = before.rows.filter(isImage);

describe("G16 T3: image rows start on their largest verifiable tier", () => {
	test("exactly the 42 listed image rows change, each as listed; the 20 others keep their start", () => {
		expect(image).toHaveLength(62);
		expect(Object.keys(changedImage)).toHaveLength(42);
		expect(Object.keys(unchangedImage)).toHaveLength(20);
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

	test("Kling 4.0's two rows carry the verified map on resolution, and no other row carries one", () => {
		const shipped = JSON.parse(readFileSync(queuePath, "utf8")) as {
			rows: {
				key: { model: string; operation: string };
				fields: (QueueField & { verified?: unknown })[];
			}[];
		};
		const mapped = shipped.rows.flatMap((row) =>
			row.fields.filter((item) => item.verified).map((item) => [id(row), item.wire, item.verified]),
		);
		expect(mapped).toEqual([
			["kling-4.0-image text-to-image", "resolution", { "8K": { size: ["1:1"] } }],
			["kling-4.0-image reference-image-edit", "resolution", { "8K": { size: ["1:1"] } }],
		]);
		const server = JSON.parse(readFileSync(videoQueuePath, "utf8")) as {
			rows: { fields: object[] }[];
		};
		expect(server.rows.some((row) => row.fields.some((item) => "verified" in item))).toBe(false);
		for (const row of shipped.rows.filter((row) => row.key.model === "kling-4.0-image")) {
			// The ranking and the shipped row read the same map: the default is a cell it accepts,
			// and 8K at auto is not one.
			expect(verifiedCell(row, preselects(row.fields))).toBe(true);
			expect(verifiedCell(row, { resolution: "8K", size: "auto" })).toBe(false);
		}
	});

	test("the verified map sits outside the contract digest", () => {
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
