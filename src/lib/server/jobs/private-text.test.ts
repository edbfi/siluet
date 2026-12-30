import { describe, expect, test } from "bun:test";
import { readForm } from "../../core/form/fields";
import type { JsonSchema } from "../../core/schema";
import { safeOptions, withoutRequest } from "./private-text";

describe("text from a provider", () => {
	const input = { prompt: 'A "small" boat\nin the northern fog at dawn', style: "watercolour" };
	const read = (text: string, options = {}) => withoutRequest(text, input, options);

	test("stays when it repeats nothing", () => {
		expect(read("Content policy violation (code 12).")).toBe("Content policy violation (code 12).");
	});
	test("loses exact copies, also as they look in JSON", () => {
		expect(read(`Refused: ${input.prompt}`)).toBe("Refused: [withheld]");
		expect(read(`Refused: ${JSON.stringify(input.prompt)}`)).toBe('Refused: "[withheld]"');
	});
	test.each([
		"Blocked words: IN THE NORTHERN FOG, at dawn",
		"Your prompt 'boat in the northern fo…' is not allowed",
		"Unknown style: Watercolour!",
		"Not allowed: small boat",
		"Not allowed: orthern fog at daw",
	])("is dropped when it still quotes some of the request: %s", (text) => {
		expect(read(text)).toBeNull();
	});
	test.each([
		["fox", "Not allowed: FOX.", null],
		["fox", "Foxes are fine", "Foxes are fine"],
		["猫", "提示词包含猫，不允许", null],
		["🦊", "Not allowed: 🦊🦊", null],
		["fox 🦊", "Not allowed: fox", null],
		[" ", "Not allowed.", "Not allowed."],
	])("a short prompt %j in %j gives %j", (prompt, text, expected) => {
		expect(withoutRequest(text, { prompt })).toBe(expected);
	});
	test("is dropped for a name or any two words in a row when nothing may be kept", () => {
		const prompt = "A photo of Siobhan in the garden";
		const text = "Sensitive word: Siobhan.";
		expect(withoutRequest(text, { prompt })).toBe(text);
		expect(withoutRequest(text, { prompt }, { strict: true })).toBeNull();
		for (const [words, reply] of [
			["Portrait of Ana in a garden", "Blocked name: Ana."],
			["Portrait of Will May in a garden", "Blocked name: Will May."],
			["Portrait of May He in a\ngarden", "Blocked name: May He."],
			["Portrait of An Do in a garden", "Blocked name: An Do."],
			["Portrait of Max in a garden", "Blocked name: Max."],
			// The provider encodes the same letters differently.
			["Portrait of Zo\u00eb in a garden", "Blocked name: Zoe\u0308."],
			["Portrait of Alexander in a garden", "Blocked name: Ａｌｅｘ…"],
			["A bottle of Zorblax™ in a garden", "Blocked brand: Zorblax."],
			["Rooms with PostImpressionistPrismaticPanels", "Not allowed: PostImpr…"],
			["公园里的王芳在画画", "敏感词：王芳"],
			["给王拍肖像", "敏感词：王"],
		])
			expect(withoutRequest(reply ?? "", { prompt: words ?? "" }, { strict: true })).toBeNull();
		const general = "The photo violates the content policy.";
		expect(withoutRequest(general, { prompt }, { strict: true })).toBe(general);
	});
	test("may name a safe option, and never the key", () => {
		const text = "The style watercolour is not available for key abc-123.";
		expect(read(text, { safe: ["watercolour"], key: "abc-123" })).toBe(
			"The style watercolour is not available for key [withheld].",
		);
	});
	test("is dropped when the prompt holds the same words as a safe option", () => {
		const twice = { speed: "turbo", prompt: "turbo" };
		const text = "Disallowed prompt: turbo";
		expect(withoutRequest(text, twice, { safe: ["turbo"], strict: true })).toBe(
			"Disallowed prompt: [withheld]",
		);
		expect(withoutRequest(text, { speed: "turbo" }, { safe: ["turbo"], strict: true })).toBe(text);
	});
	test("is dropped without a request to compare it with", () => {
		expect(withoutRequest("Anything", null)).toBeNull();
	});
});

test("only options that say nothing private are kept, under their labels", () => {
	const schema: JsonSchema = {
		type: "object",
		properties: {
			prompt: { type: "string", title: "Prompt" },
			n: { type: "integer" },
			hd: { type: "boolean" },
			size: { type: "string" },
			style: { type: "string", enum: ["natural", "vivid"] },
			voice: { type: "string", "x-suggestions": ["Nova"] },
			camera: {
				type: "object",
				title: "Camera",
				properties: { move: { enum: ["pan"] }, note: { type: "string" } },
			},
			image_urls: { type: "array", items: { type: "string", format: "uri" } },
		},
	};
	const input = {
		prompt: "A secret",
		n: 2,
		hd: true,
		size: "1024x768",
		style: "vivid",
		voice: "my own words",
		camera: { move: "pan", note: "private" },
		image_urls: ["https://private.example.com/a.png"],
		typed: "by hand",
	};
	const looksLikeSize = { prompt: "1920x1080" };
	expect(safeOptions(readForm(schema, []), looksLikeSize)).toEqual([]);
	expect(withoutRequest("Not allowed: 1920x1080", looksLikeSize)).toBe("Not allowed: [withheld]");
	expect(safeOptions(readForm(schema, []), input)).toEqual([
		{ label: "Count", value: 2 },
		{ label: "HD", value: true },
		{ label: "Size", value: "1024x768" },
		{ label: "Style", value: "vivid" },
		{ label: "Camera › Move", value: "pan" },
	]);
});
