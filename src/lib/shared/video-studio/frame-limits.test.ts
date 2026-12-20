import { describe, expect, test } from "bun:test";
import { cellVerdict } from "../../server/providers/poyo/catalog/frames/verdict";
import {
	areaLimit,
	edgeLimit,
	h3MaxWidescreenAllowance,
	pictureFits,
	videoByteLimit as serverVideoByteLimit,
} from "../../server/services/video-media/limits";
import { fitsLabelFrame, labelFrameLimits, videoByteLimit } from "./frame-limits";

test("Gallery accepts the widescreen frame offered by H3 Max text Review", () => {
	const cell = cellVerdict("h3-max", { resolution: "1080p", aspect_ratio: "21:9" });
	if (cell.state !== "offered" || !("frame" in cell))
		throw new Error("Missing H3 Max widescreen frame");
	expect(pictureFits(cell.frame.width, cell.frame.height, h3MaxWidescreenAllowance)).toBe(true);
	expect(pictureFits(cell.frame.width, cell.frame.height, undefined)).toBe(false);
});

describe("frame caps stay at D6 until G14", () => {
	test("one constant holds 1,920 px per edge and 2,073,600 px, inclusive", () => {
		expect(labelFrameLimits).toEqual({ edge: 1920, area: 2_073_600 });
		expect([edgeLimit, areaLimit]).toEqual([labelFrameLimits.edge, labelFrameLimits.area]);
		expect(serverVideoByteLimit).toBe(videoByteLimit);
		expect(fitsLabelFrame({ width: 1921, height: 1080 })).toBe(false);
		expect(fitsLabelFrame({ width: 1440, height: 1440 })).toBe(true);
		expect(fitsLabelFrame({ width: 1920, height: 1080 })).toBe(true);
	});
});
