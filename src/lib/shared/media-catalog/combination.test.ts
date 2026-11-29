import { expect, test } from "bun:test";
import { combinationApplies, matchesValue, refusedBy } from "./combination";
import { customSizeError } from "./custom-size";

test("the custom-size matcher matches a canonical WxH, narrowed by its bounds, and no preset", () => {
	const custom = { custom: true } as const;
	expect(matchesValue(custom, "2048x1536")).toBe(true);
	for (const value of [
		"auto",
		"16:9",
		"1:1 HD",
		"2048X1536",
		"02048x1536",
		" 2048x1536",
		2048,
		undefined,
	])
		expect(matchesValue(custom, value)).toBe(false);
	expect(matchesValue({ custom: true, pixelsAbove: 4_194_304 }, "2048x2048")).toBe(false);
	expect(matchesValue({ custom: true, pixelsAbove: 4_194_304 }, "2080x2048")).toBe(true);
	expect(matchesValue({ custom: true, longEdgeNot: 3840 }, "3840x2160")).toBe(false);
	expect(matchesValue({ custom: true, longEdgeNot: 3840 }, "2048x1536")).toBe(true);
});

test("a listed value matches by equality, and {any: true} any value that is sent", () => {
	expect(matchesValue("auto", "auto")).toBe(true);
	expect(matchesValue("auto", "1:1")).toBe(false);
	expect(matchesValue({ any: true }, 80)).toBe(true);
	expect(matchesValue({ any: true }, undefined)).toBe(false);
	expect(combinationApplies({ when: { size: { custom: true } } }, { size: "1024x1024" })).toBe(
		true,
	);
	expect(combinationApplies({ when: { size: { custom: true } } }, { size: "auto" })).toBe(false);
	expect(refusedBy(["16:9", { custom: true }], "1024x1024")).toBe(true);
	expect(refusedBy(["16:9", { custom: true }], "auto")).toBe(false);
});

test("a custom range checks divisibility, sides, aspect and pixels", () => {
	const range = {
		multipleOf: 16,
		minSide: 768,
		maxSide: 3840,
		maxAspect: 3,
		minPixels: 655_360,
		maxPixels: 8_294_400,
	};
	expect(customSizeError(range, "2048x1536")).toBeNull();
	expect(customSizeError(range, "2050x1536")).toBe("has a side not divisible by 16");
	expect(customSizeError(range, "752x1024")).toBe("has a side under 768 pixels");
	expect(customSizeError(range, "3856x1536")).toBe("has a side over 3840 pixels");
	expect(customSizeError(range, "3072x768")).toBe("has an aspect ratio over 3:1");
	expect(customSizeError({ minPixels: 655_360 }, "800x800")).toBe("has fewer than 655,360 pixels");
	expect(customSizeError(range, "3840x2176")).toBe("has more than 8,294,400 pixels");
	expect(customSizeError(range, "1:1")).toBe("is not a canonical WIDTHxHEIGHT");
});
