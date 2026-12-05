import { describe, expect, test } from "bun:test";
import { poyoQueueRows as queueRows } from "./image-queue";
import {
	largestOffered,
	nearestTier,
	type RankedRow,
	ratioOf,
	tierField,
	tierRank,
	verifiedCell,
} from "./largest-output";
import { closestValue } from "./ratio-match";
import { videoQueueRows } from "./video-queue";

type Row = RankedRow & { key: { model: string; operation: string } };
const imageRows = queueRows as unknown as Row[];
const videoRows = videoQueueRows as unknown as Row[];
const rowOf = (rows: Row[], model: string, operation: string) => {
	const found = rows.find(({ key }) => key.model === model && key.operation === operation);
	if (!found) throw new Error(`${model} ${operation} is not projected`);
	return found;
};
const rank = (value: string) => tierRank(value)?.rank ?? Number.NaN;
const enumField = (wire: string, values: string[]) => ({ wire, kind: "enum", values });

describe("tierRank", () => {
	test("tier labels rank case-insensitively in one order", () => {
		expect(rank("1k")).toBe(rank("1K"));
		expect(rank("1080P")).toBe(rank("1080p"));
		const images = ["0.5K", "1K", "1.5K", "2K", "3K", "4K", "8K"].map(rank);
		expect(images).toEqual([...images].sort((a, b) => a - b));
		expect(new Set(images).size).toBe(images.length);
		const video = ["360p", "480p", "540p", "720p", "768p", "1080p", "2k", "1440p", "4k", "8K"].map(
			rank,
		);
		expect(video).toEqual([...video].sort((a, b) => a - b));
		expect(new Set(video).size).toBe(video.length);
		expect(tierRank("4K")).toEqual({ kind: "label", rank: 4096 });
	});

	test("vidu-q4's mixed enum ranks 540p < 720p < 1080p < 2k < 4k", () => {
		const mixed = ["4k", "540p", "2k", "1080p", "720p"];
		expect([...mixed].sort((a, b) => rank(a) - rank(b))).toEqual([
			"540p",
			"720p",
			"1080p",
			"2k",
			"4k",
		]);
	});

	test("768p sits between 720p and 1080p", () => {
		expect(rank("720p")).toBeLessThan(rank("768p"));
		expect(rank("768p")).toBeLessThan(rank("1080p"));
	});

	test("names without a number never rank", () => {
		for (const value of ["auto", "adaptive", "1:1 HD", "16:9", "1:1"])
			expect(tierRank(value)).toBeNull();
	});

	test("pixel areas are their own kind, ranked by area with their ratio", () => {
		expect(tierRank("1920*1080")).toEqual({ kind: "area", rank: 2_073_600, ratio: 1920 / 1080 });
		expect(tierRank("1024x1536")).toEqual({ kind: "area", rank: 1_572_864, ratio: 1024 / 1536 });
		expect(tierRank("1920*1080")?.kind).not.toBe(tierRank("4K")?.kind);
		expect(ratioOf("16:9")).toBe(16 / 9);
		expect(ratioOf("auto")).toBeNull();
	});
});

describe("tierField", () => {
	test("finds the tier wherever its values are, and none on a ratio-only field", () => {
		const wan = rowOf(videoRows, "wan2.5-text-to-video", "text-to-video");
		expect(tierField(wan.fields)?.wire).toBe("aspect_ratio");
		const seedream = rowOf(imageRows, "seedream-4.5", "text-to-image");
		expect(tierField(seedream.fields)?.wire).toBe("size");
		expect(tierField([enumField("size", ["auto", "1:1", "16:9"])])).toBeUndefined();
	});
});

describe("largestOffered", () => {
	test("tied areas go to the preselect's orientation", () => {
		const wan = rowOf(videoRows, "wan2.5-text-to-video", "text-to-video");
		expect(largestOffered(wan, { aspect_ratio: "832*480", duration: 5 })[0]).toEqual({
			aspect_ratio: "1920*1080",
			duration: 5,
		});
		expect(largestOffered(wan, { aspect_ratio: "480*832", duration: 5 })[0].aspect_ratio).toBe(
			"1080*1920",
		);
	});

	test("ratios within 1e-9 of each other tie, and schema order decides", () => {
		// 1536x1024 and 1024x1536 are equally far from 1:1; schema order puts 1024x1536 first.
		const gpt = rowOf(imageRows, "gpt-image-1.5", "text-to-image");
		expect(largestOffered(gpt, { size: "1024x1024" })[0]).toEqual({ size: "1024x1536" });
		const near = {
			fields: [enumField("size", ["1000x1000", "1000x1500", "1500x1000"])],
		} satisfies RankedRow;
		expect(largestOffered(near, { size: "1000x1000" }).map(({ size }) => size)).toEqual([
			"1000x1500",
			"1500x1000",
			"1000x1000",
		]);
	});

	test("a combination refuses in either direction", () => {
		const fields = [
			enumField("resolution", ["1K", "2K", "4K"]),
			enumField("size", ["1:1", "16:9"]),
		];
		const tierRefused = {
			fields,
			combinations: [{ when: { size: "1:1" }, refuses: { resolution: ["4K"] } }],
		} satisfies RankedRow;
		const ratioRefused = {
			fields,
			combinations: [{ when: { resolution: "4K" }, refuses: { size: ["1:1"] } }],
		} satisfies RankedRow;
		for (const row of [tierRefused, ratioRefused])
			expect(largestOffered(row, { resolution: "1K", size: "1:1" })[0]).toEqual({
				resolution: "4K",
				size: "16:9",
			});
	});

	test("gpt-image-2 gives 4K at 16:9: auto refuses 4K, and schema order decides", () => {
		const gpt = rowOf(imageRows, "gpt-image-2", "text-to-image");
		expect(largestOffered(gpt, { quality: "low", resolution: "1K", size: "auto" })[0]).toEqual({
			quality: "low",
			resolution: "4K",
			size: "16:9",
		});
	});

	test("a verified map accepts 8K only at 1:1, and Kling gives 8K at 1:1 only", () => {
		const kling = {
			fields: [
				{
					...enumField("resolution", ["2K", "4K", "8K"]),
					verified: { "8K": { size: ["1:1"] } },
				},
				enumField("size", ["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9"]),
			],
		} satisfies RankedRow;
		expect(verifiedCell(kling, { resolution: "8K", size: "1:1" })).toBe(true);
		for (const size of ["auto", "16:9", "3:2"])
			expect(verifiedCell(kling, { resolution: "8K", size })).toBe(false);
		for (const resolution of ["4K", "2K"])
			for (const size of kling.fields[1].values)
				expect(verifiedCell(kling, { resolution, size })).toBe(true);
		const ranked = largestOffered(kling, { resolution: "2K", size: "auto" }, (options) =>
			verifiedCell(kling, options),
		);
		expect(ranked[0]).toEqual({ resolution: "8K", size: "1:1" });
		expect(ranked.filter(({ resolution }) => resolution === "8K")).toHaveLength(1);
		expect(ranked[1]).toEqual({ resolution: "4K", size: "auto" });
	});

	test("flux-3/text-to-video gives 1080p at 4:3, the closest offered ratio to 21:9", () => {
		const flux = rowOf(videoRows, "flux-3/text-to-video", "text-to-video");
		const options = { aspect_ratio: "21:9", duration: 5, resolution: "720p", sound: true };
		expect(largestOffered(flux, options)[0]).toEqual({
			...options,
			aspect_ratio: "4:3",
			resolution: "1080p",
		});
	});

	test("seedance-2's starting frame gives 720p: its held 1080p is never a candidate", () => {
		const seedance = rowOf(videoRows, "seedance-2", "first-frame-to-video");
		const options = { aspect_ratio: "1:1", duration: 4, generate_audio: false, resolution: "480p" };
		const ranked = largestOffered(seedance, options);
		expect(ranked[0]).toEqual({ ...options, resolution: "720p" });
		expect(ranked.some(({ resolution }) => resolution === "1080p" || resolution === "4k")).toBe(
			false,
		);
	});

	test("an optional ratio left out stays out, and a tier left out has no candidates", () => {
		const fields = [enumField("resolution", ["1K", "2K"]), enumField("size", ["1:1", "16:9"])];
		expect(largestOffered({ fields }, { resolution: "1K" })[0]).toEqual({ resolution: "2K" });
		expect(largestOffered({ fields }, { size: "1:1" })).toEqual([]);
	});

	test("a row without a tier has no candidates", () => {
		expect(
			largestOffered({ fields: [enumField("size", ["auto", "1:1"])] }, { size: "auto" }),
		).toEqual([]);
	});
});

describe("nearestTier", () => {
	const field = enumField("resolution", ["1K", "2K", "4K"]);
	test("the nearest allowed tier wins, and a tie goes up", () => {
		expect(nearestTier(field, "4K", (value) => value !== "4K")).toBe("2K");
		expect(nearestTier(field, "1K", (value) => value !== "1K")).toBe("2K");
		expect(nearestTier(field, "2K", (value) => value !== "2K")).toBe("4K");
		expect(nearestTier(field, "4K", (value) => value === "1K")).toBe("1K");
	});

	test("an unranked current value, or no allowed tier, gives none", () => {
		const mixed = enumField("size", ["2K", "4K", "1:1", "16:9"]);
		expect(nearestTier(mixed, "16:9", () => true)).toBeUndefined();
		expect(nearestTier(field, "4K", () => false)).toBeUndefined();
	});
});

describe("ties (G15)", () => {
	// Two log distances near ln 20 ≈ 3.0 that differ by about 2e-9: within 1e-9 × max(1, a, b),
	// though not within an absolute 1e-9. Both rankings call them a tie and keep schema order.
	const values = ["1:20.00000004", "20:1"];
	test("largestOffered ranks ratios at that distance as a tie, in schema order", () => {
		const row = { fields: [enumField("resolution", ["2K"]), enumField("aspect_ratio", values)] };
		const ranked = largestOffered(row, { resolution: "2K", aspect_ratio: "1:1" });
		expect(ranked.map((options) => options.aspect_ratio)).toEqual(values);
	});
	test("the ratio matcher ties them too", () => {
		expect(closestValue(values, { width: 1, height: 1 }, undefined, () => true)).toBe(values[0]);
	});
});
