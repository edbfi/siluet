import { expect, test } from "bun:test";
import { pixverseTagProblem } from "./pixverse";

test("each PixVerse slot needs a spaced mention, independent of order and repeated punctuation", () => {
	const ten = Array.from({ length: 10 }, (_, i) => `@image${10 - i} moves`).join(", ");
	expect(pixverseTagProblem(`${ten}. See @image1, then @image10.`, 10)).toBeNull();
	expect(pixverseTagProblem(ten.replace("@image1 moves", ""), 10)).toContain("@image1 ");
	expect(pixverseTagProblem(ten.replace("@image10 moves", ""), 10)).toContain("@image10 ");
	for (const prompt of [
		"@image1.",
		"@image1\nmoves",
		"@image1\tmoves",
		"end @image1",
		"é@image1 moves",
		"_@image1 moves",
		"字@image1 moves",
	])
		expect(pixverseTagProblem(prompt, 1)).toContain("@image1 ");
});

test("PixVerse rejects numbered media tags outside the supplied images and leaves other prose alone", () => {
	const prompt = "Track @image1 between a@image2.com and @image3rd, @image3_ or @image3字.";
	expect(pixverseTagProblem(prompt, 1)).toBeNull();
	for (const tag of ["@image0", "@image01", "@image2", "@Image1", "@VIDEO1", "@audio1"])
		expect(pixverseTagProblem(`${prompt} (${tag})`, 1)).toBeTruthy();
});
