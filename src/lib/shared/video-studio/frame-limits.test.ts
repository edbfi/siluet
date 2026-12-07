import { describe, expect, test } from "bun:test";
import {
	areaLimit,
	edgeLimit,
	videoByteLimit as serverVideoByteLimit,
} from "../../server/services/video-media/limits";
import { fitsLabelFrame, labelFrameLimits, videoByteLimit } from "./frame-limits";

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
