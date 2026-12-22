import { describe, expect, test } from "bun:test";
import { fitsLabelFrame } from "./frame-limits";
import {
	areaFrame,
	fitsShape,
	frameAt,
	frameRatio,
	frameShapeFits,
	frameShapeRefusal,
	frameTier,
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

describe("a local starting frame against the tier's stated shape (G8c)", () => {
	test("each tier's endpoint fits in both orientations, and one pixel past it does not", () => {
		for (const [tier, fits, over] of [
			["768p", [2500, 1000], [2501, 1000]],
			["480p", [4000, 1000], [4001, 1000]],
			["720p", [8000, 3000], [8001, 3000]],
			["540p", [3500, 1000], [3501, 1000]],
			["360p", [5000, 1000], [5001, 1000]],
		] as const) {
			expect(frameShapeFits(tier, fits[0], fits[1])).toBe(true);
			expect(frameShapeFits(tier, fits[1], fits[0])).toBe(true);
			expect(frameShapeFits(tier, over[0], over[1])).toBe(false);
			expect(frameShapeFits(tier, over[1], over[0])).toBe(false);
		}
	});

	test("5200 × 1000 at 360p is inside D6's frame limits and outside the stated shape", () => {
		// 5.2:1 at 368 px rounds to 1920 × 368, inside Gallery's limits, but the shape is 5:1.
		expect(fitsLabelFrame(frameAt("360p", 5.2))).toBe(true);
		expect(frameShapeFits("360p", 5200, 1000)).toBe(false);
	});

	test("a tier without a stated shape never fits", () => {
		expect(frameShapeFits("1080p", 1000, 1000)).toBe(false);
		expect(frameShapeFits("4k", 1000, 1000)).toBe(false);
	});

	test("the tier reads `Np` from the body, case-insensitively, then from the row's fixed values", () => {
		expect(frameTier({ resolution: "768P" })).toBe("768p");
		expect(frameTier({ resolution: "768p" })).toBe("768p");
		expect(frameTier({}, { resolution: "720p" })).toBe("720p");
		expect(frameTier({ resolution: "480p" }, { resolution: "720p" })).toBe("480p");
		expect(frameTier({ resolution: "4k" })).toBeNull();
		expect(frameTier({}, { duration: 8 })).toBeNull();
		expect(frameTier({ resolution: 768 })).toBeNull();
		expect(frameTier({})).toBeNull();
	});

	test("the refusal names the frame's size and only the offered tiers that fit, in row order", () => {
		expect(frameShapeRefusal("768p", 3000, 1000, ["480p", "768p", "1080p"])).toBe(
			"At 768p Siluet accepts a starting frame between 2:5 and 5:2. This frame is 3000 × 1000 (3:1). Crop it or choose 480p (1:4 to 4:1).",
		);
		expect(frameShapeRefusal("768p", 1000, 3000, ["480p", "768p"])).toBe(
			"At 768p Siluet accepts a starting frame between 2:5 and 5:2. This frame is 1000 × 3000 (1:3). Crop it or choose 480p (1:4 to 4:1).",
		);
		expect(frameShapeRefusal("720p", 3000, 1000, ["360p", "540p", "720p", "1080p"])).toBe(
			"At 720p Siluet accepts a starting frame between 3:8 and 8:3. This frame is 3000 × 1000 (3:1). Crop it or choose 360p (1:5 to 5:1) or 540p (2:7 to 7:2).",
		);
		const none = frameShapeRefusal("768p", 6000, 1000, ["480p", "768p"]);
		expect(none).toBe(
			"At 768p Siluet accepts a starting frame between 2:5 and 5:2. This frame is 6000 × 1000 (6:1). Crop it to an allowed shape.",
		);
		for (const text of [none, frameShapeRefusal("768p", 3000, 1000, ["480p", "768p"])])
			expect(text).not.toContain("link");
	});

	test("a ratio with a term over 20 is written long ÷ short, rounded up to two decimals", () => {
		expect(frameRatio(2501, 1000)).toBe("2.51:1");
		expect(frameRatio(1000, 2501)).toBe("1:2.51");
		expect(frameRatio(2510, 1000)).toBe("2.51:1");
		expect(frameRatio(2600, 1000)).toBe("13:5");
		expect(frameRatio(3000, 2000)).toBe("3:2");
		expect(frameRatio(1000, 1000)).toBe("1:1");
		expect(frameRatio(4001, 1000)).toBe("4.01:1");
		expect(frameRatio(4100, 1000)).toBe("4.1:1");
		expect(frameShapeRefusal("768p", 2501, 1000, ["768p"])).toContain(
			"This frame is 2501 × 1000 (2.51:1).",
		);
	});
});

test("a model input limit gives crop advice even if another Gallery tier could fit", () => {
	expect(frameShapeRefusal("720p", 780, 300, ["480p", "720p"], [5, 2])).toBe(
		"At 720p this model requires a starting frame between 2:5 and 5:2. This frame is 780 × 300 (13:5). Crop it to fit that range.",
	);
});

test("every stated shape has an exact bound with the same ratio", () => {
	for (const [tier, shape] of Object.entries(shapeTiers)) {
		if (!shape) continue;
		// At a height of 600 every stated ratio has a whole width: that frame fits, one pixel wider does not.
		const width = Math.round(shape.ratio * 600);
		expect(width).toBe(shape.ratio * 600);
		expect([tier, frameShapeFits(tier, width, 600)]).toEqual([tier, true]);
		expect([tier, frameShapeFits(tier, width + 1, 600)]).toEqual([tier, false]);
	}
});

test("a refused ending frame is named as one", () => {
	const refusal = frameShapeRefusal("720p", 3000, 1000, ["480p", "720p"], undefined, "ending");
	expect(refusal).toStartWith("At 720p Siluet accepts an ending frame between 3:8 and 8:3.");
	expect(refusal).toContain("480p (1:4 to 4:1)");
	expect(frameShapeRefusal("720p", 780, 300, ["720p"], [5, 2], "ending")).toStartWith(
		"At 720p this model requires an ending frame between 2:5 and 5:2.",
	);
});
