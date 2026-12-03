import { describe, expect, test } from "bun:test";
import { hintDisplay, hintToken } from "./poyo-references";

const h3 = { template: "Image {n}", first: 1 } as const;
const grok = { template: "<IMAGE_{n}>", first: 0 } as const;

describe("a reference row's prompt hint (G8b)", () => {
	test("each slot's token counts from the hint's first index", () => {
		expect(hintToken(h3, 1)).toBe("Image 1");
		expect(hintToken(h3, 9)).toBe("Image 9");
		expect(hintToken(grok, 1)).toBe("<IMAGE_0>");
		expect(hintToken(grok, 7)).toBe("<IMAGE_6>");
	});

	test("a promised order maps each slot to its token", () => {
		expect(hintDisplay({ order: { promised: true }, hint: h3 }, 9)).toEqual({
			slots: [
				"Image 1",
				"Image 2",
				"Image 3",
				"Image 4",
				"Image 5",
				"Image 6",
				"Image 7",
				"Image 8",
				"Image 9",
			],
		});
	});

	test("a caveated row shows its hint once, without slot mapping", () => {
		expect(hintDisplay({ order: { caveat: true }, hint: grok }, 7)).toEqual({
			once: "Poyo.ai names references in the prompt as <IMAGE_0>, <IMAGE_1> and so on.",
		});
	});

	test("a row without a hint shows none", () => {
		expect(hintDisplay({ order: { caveat: true } }, 4)).toBeNull();
		expect(hintDisplay({ order: { promised: true } }, 4)).toBeNull();
		// The browser's hint-less rows carry no order at all.
		expect(hintDisplay({}, 4)).toBeNull();
	});
});
