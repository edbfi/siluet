import { describe, expect, test } from "bun:test";
import { fitsLabelFrame } from "./frame-limits";
import {
	areaFrame,
	fitsShape,
	frameAt,
	roundUp16,
	shapeTiers,
	statedShape,
	widestAreaRatio,
} from "./frame-shape";

// Decision 4: a tier's frame at ratio r ≥ 1 is (roundUp16(r × roundUp16(N)), roundUp16(N)),
// transposed for r < 1, and the long-to-short limit is 1920 / roundUp16(N).
const endpoints = [
	["360p", 5, 1840, 368],
	["480p", 4, 1920, 480],
	["540p", 3.5, 1904, 544],
	["720p", 8 / 3, 1920, 720],
	["768p", 2.5, 1920, 768],
] as const;

describe("each offered tier's shape bound", () => {
	test("roundUp16 rounds each edge up to a multiple of 16", () => {
		expect([360, 480, 540, 720, 768, 1080].map(roundUp16)).toEqual([368, 480, 544, 720, 768, 1088]);
	});

	test("the stated endpoint's frame fits, in both orientations, on the actual rounded dimensions", () => {
		for (const [tier, ratio, width, height] of endpoints) {
			expect(statedShape(tier)?.ratio).toBeCloseTo(ratio, 10);
			const landscape = frameAt(tier, ratio);
			expect(landscape).toEqual({ width, height });
			expect(fitsLabelFrame(landscape)).toBe(true);
			const portrait = frameAt(tier, 1 / ratio);
			expect(portrait).toEqual({ width: height, height: width });
			expect(fitsLabelFrame(portrait)).toBe(true);
			expect(fitsShape(tier, ratio)).toBe(true);
			expect(fitsShape(tier, 1 / ratio)).toBe(true);
		}
	});

	test("a shape just above 1920 / roundUp16(N) rounds to a long edge over 1,920 and does not fit", () => {
		for (const [tier] of endpoints) {
			const short = roundUp16(Number.parseInt(tier, 10));
			const over = 1920 / short + 0.01;
			const frame = frameAt(tier, over);
			expect(frame.width).toBeGreaterThan(1920);
			expect(fitsShape(tier, over)).toBe(false);
			expect(fitsShape(tier, 1 / over)).toBe(false);
		}
	});

	test("the table states each tier's shape and wording", () => {
		expect(Object.entries(shapeTiers).map(([tier, entry]) => [tier, entry?.label ?? null])).toEqual(
			[
				["360p", "about 1:5 and 5:1"],
				["480p", "1:4 and 4:1"],
				["540p", "about 2:7 and 7:2"],
				["720p", "3:8 and 8:3"],
				["768p", "2:5 and 5:2"],
				["1080p", null],
			],
		);
		expect(statedShape("1080P")).toBeNull();
		expect(statedShape("4k")).toBeNull();
	});
});

describe("1080p is not offered: its widest fitting shape is below 2.5:1", () => {
	test("16:9 rounds to 1920 × 1088 and fails the area cap", () => {
		const frame = areaFrame("1080p", 16 / 9);
		expect(frame).toEqual({ width: 1920, height: 1088 });
		expect(frame.width * frame.height).toBe(2_088_960);
		expect(fitsLabelFrame(frame)).toBe(false);
		expect(fitsShape("1080p", 16 / 9)).toBe(false);
	});

	test("the widest fitting shapes are about 1.76:1 (short edge) and 1.44:1 (1728 × 1200, area)", () => {
		expect(1920 / roundUp16(1080)).toBeCloseTo(1.7647, 4);
		// The short-edge reading's long edge reaches 1,920 px at 1920 / 1088 and passes it beyond.
		expect(frameAt("1080p", 1920 / 1088).width).toBe(1920);
		expect(frameAt("1080p", 1920 / 1088 + 0.01).width).toBeGreaterThan(1920);
		expect(widestAreaRatio("1080p")).toBeCloseTo(1.44, 10);
		expect(areaFrame("1080p", 1.44)).toEqual({ width: 1728, height: 1200 });
		expect(fitsLabelFrame(areaFrame("1080p", 1.44))).toBe(true);
		expect(fitsShape("1080p", 1.44)).toBe(true);
		expect(fitsShape("1080p", 1.45)).toBe(false);
		expect(widestAreaRatio("1080p")).toBeLessThan(2.5);
	});

	test("1:1 fits both readings (1088 × 1088; 1440 × 1440)", () => {
		expect(frameAt("1080p", 1)).toEqual({ width: 1088, height: 1088 });
		expect(areaFrame("1080p", 1)).toEqual({ width: 1440, height: 1440 });
		expect(fitsShape("1080p", 1)).toBe(true);
	});
});
