import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
	chosenNotice,
	closestValue,
	inputStep,
	linkShapeLine,
	matchAnnouncement,
	matchButtonLabel,
	nextSource,
	type RatioEvent,
	type RatioSource,
	sameDistance,
	shapeLabel,
	shapeOf,
} from "./ratio-match";

const all = () => true;

describe("shapeOf", () => {
	test("names a ratio for p:q, p:q HD and canonical WxH, and nothing else", () => {
		expect(shapeOf("3:2")).toBe(1.5);
		expect(shapeOf("1:1 HD")).toBe(1);
		expect(shapeOf("1536x1024")).toBe(1.5);
		for (const value of [
			"2K",
			"4K",
			"3K",
			"720p",
			"auto",
			"adaptive",
			"1920*1080",
			"0:1",
			"WxH",
			3,
		])
			expect(shapeOf(value)).toBeNull();
	});
});

describe("sameDistance", () => {
	test("ties within 1e-9 × max(1, a, b), and never across a finite and an infinite distance", () => {
		expect(sameDistance(0.5, 0.5 + 5e-10)).toBe(true);
		expect(sameDistance(0.5, 0.5 + 2e-9)).toBe(false);
		// Relative above 1: 1e-9 × 10.
		expect(sameDistance(10, 10 + 9e-9)).toBe(true);
		expect(sameDistance(10, 10 + 2e-8)).toBe(false);
		expect(sameDistance(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBe(true);
		expect(sameDistance(1, Number.POSITIVE_INFINITY)).toBe(false);
		expect(sameDistance(Number.NaN, Number.NaN)).toBe(false);
	});
});

describe("closestValue", () => {
	const nano = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
	test("picks the closest by log distance", () => {
		expect(closestValue(nano, { width: 3000, height: 2000 }, "1:1", all)).toBe("3:2");
		expect(closestValue(nano, { width: 2000, height: 3000 }, "1:1", all)).toBe("2:3");
		expect(closestValue(nano, { width: 6000, height: 1500 }, "1:1", all)).toBe("21:9");
		expect(closestValue(nano, { width: 1080, height: 1350 }, "1:1", all)).toBe("4:5");
		expect(closestValue(nano, { width: 3024, height: 4032 }, "1:1", all)).toBe("3:4");
	});

	test("a tie goes to the input's orientation, then the preselect, then schema order", () => {
		// A square input on 16:9 and 9:16 keeps the preselect.
		expect(closestValue(["16:9", "9:16"], { width: 2048, height: 2048 }, "16:9", all)).toBe("16:9");
		expect(closestValue(["9:16", "16:9"], { width: 2048, height: 2048 }, "16:9", all)).toBe("16:9");
		// 1:1 HD ties with 1:1 and loses on schema order.
		expect(closestValue(["auto", "1:1", "1:1 HD"], { width: 5, height: 5 }, "auto", all)).toBe(
			"1:1",
		);
		// Orientation before the preselect: a barely landscape input ties 1:2 and 2:1.
		expect(closestValue(["1:2", "2:1"], { width: 1.0000000001, height: 1 }, "1:2", all)).toBe(
			"2:1",
		);
	});

	test("tiers, auto and adaptive are never candidates", () => {
		expect(closestValue(["2K", "4K", "auto", "adaptive"], { width: 3, height: 2 }, "4K", all)).toBe(
			undefined,
		);
		expect(closestValue(["auto", "16:9"], { width: 1, height: 1 }, "auto", all)).toBe("16:9");
	});

	test("the filter runs before ranking", () => {
		expect(
			closestValue(nano, { width: 3000, height: 2000 }, "1:1", (value) => value !== "3:2"),
		).toBe("4:3");
	});

	test("an unknown, zero or NaN shape returns the preselect", () => {
		for (const shape of [
			null,
			undefined,
			{ width: 0, height: 10 },
			{ width: 10, height: 0 },
			{ width: Number.NaN, height: 10 },
			{ width: Number.POSITIVE_INFINITY, height: 10 },
		])
			expect(closestValue(nano, shape, "1:1", all)).toBe("1:1");
	});
});

describe("ratio sources", () => {
	test("every transition: a creator's choice sticks until Match, a reset or another pick", () => {
		const sources: RatioSource[] = ["default", "matched", "chosen"];
		const events: RatioEvent[] = ["shape", "pick", "match", "revert", "reset"];
		const table = Object.fromEntries(
			sources.map((source) => [
				source,
				Object.fromEntries(events.map((event) => [event, nextSource(source, event)])),
			]),
		);
		expect(table).toEqual({
			// A known shape makes a field that is not chosen matched, even when its value stays.
			default: {
				shape: "matched",
				pick: "chosen",
				match: "matched",
				revert: "default",
				reset: "default",
			},
			matched: {
				shape: "matched",
				pick: "chosen",
				match: "matched",
				revert: "default",
				reset: "default",
			},
			chosen: {
				shape: "chosen",
				pick: "chosen",
				match: "matched",
				revert: "chosen",
				reset: "default",
			},
		});
	});

	test("an input change matches a known shape, keeps the value while the matched file is away, and reverts otherwise", () => {
		const a = {};
		const b = {};
		const shape = { width: 3, height: 2 };
		expect(inputStep({ kind: "file", file: a, shape, failed: false }, null)).toBe("match");
		// Staging, expiry, unavailable and suspend leave the same file without a shape.
		expect(inputStep({ kind: "file", file: a, shape: null, failed: false }, a)).toBe("keep");
		expect(inputStep({ kind: "file", file: a, shape: null, failed: true }, a)).toBe("keep");
		// A replacement staging keeps it; a replacement that fails reverts.
		expect(inputStep({ kind: "file", file: b, shape: null, failed: false }, a)).toBe("keep");
		expect(inputStep({ kind: "file", file: b, shape: null, failed: true }, a)).toBe("revert");
		// Removed, a link, or a link or empty slot reordered first.
		expect(inputStep({ kind: "empty" }, a)).toBe("revert");
		expect(inputStep({ kind: "link" }, a)).toBe("revert");
	});
});

describe("wording", () => {
	const shape = { width: 3000, height: 2000 };
	test("names the match, the chosen value, the Match button and the link line", () => {
		expect(matchAnnouncement("aspect ratio", "3:2", "reference 1", shape)).toBe(
			"Aspect ratio 3:2, the closest this model offers to reference 1 (3000 × 2000).",
		);
		expect(matchAnnouncement("size", "auto", "reference 1", shape, true)).toBe(
			"Size auto, which follows reference 1.",
		);
		expect(matchAnnouncement("size", undefined, "reference 1", shape, true)).toBe(
			"Size left out: the model default follows reference 1.",
		);
		expect(chosenNotice("16:9", "reference 1", shape)).toBe(
			"You chose 16:9. Reference 1 is 3000 × 2000 (3:2).",
		);
		// A field left out is the model default; Custom's empty size is not.
		expect(chosenNotice(undefined, "reference 1", shape)).toBe(
			"You chose Model default. Reference 1 is 3000 × 2000 (3:2).",
		);
		expect(chosenNotice("", "reference 1", shape)).toBe(
			"You chose a custom size. Reference 1 is 3000 × 2000 (3:2).",
		);
		expect(matchButtonLabel("4:3", false, "reference 1", shape)).toBe(
			"Use 4:3, closest to 3000 × 2000",
		);
		expect(matchButtonLabel("auto", true, "the starting frame", shape)).toBe(
			"Use auto, which follows the starting frame",
		);
		expect(matchButtonLabel(undefined, true, "reference 1", shape)).toBe(
			"Use Model default, which follows reference 1",
		);
		expect(linkShapeLine("reference 1", "size")).toBe(
			"Siluet does not open links, so it cannot match reference 1's shape. Choose the size yourself.",
		);
		expect(linkShapeLine("reference image 1", "aspect ratio")).toBe(
			"Siluet does not open links, so it cannot match reference image 1's shape. Choose the aspect ratio yourself.",
		);
		expect(linkShapeLine("the starting frame", "aspect ratio")).toBe(
			"Siluet does not open links, so it cannot match the starting frame's shape. Choose the aspect ratio yourself.",
		);
		expect(shapeLabel({ width: 3001, height: 2000 })).toBe("3001 × 2000");
	});
});

test("ratio-match.ts imports neither composer module", () => {
	const source = readFileSync(new URL("./ratio-match.ts", import.meta.url), "utf8");
	expect(source).not.toMatch(/from\s+["'][^"']*\/derived(-video)?["']/);
	expect(source).not.toMatch(/^import\s/m);
});
