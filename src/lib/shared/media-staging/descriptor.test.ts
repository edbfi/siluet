import { expect, test } from "bun:test";
import { parseStageDescriptor, parseStageShape, parseWavStageDescriptor } from "./descriptor";

const valid = {
	mime: "image/jpeg" as const,
	transform: "reencoded-rotation" as const,
	draft: crypto.randomUUID(),
	handle: crypto.randomUUID(),
	digest: "a".repeat(64),
	size: 1234,
	deadline: 1_800_000_000_000,
};

test("legacy descriptors parse without adding a generation", () => {
	expect(parseStageDescriptor(valid)).toEqual(valid);
	expect(parseStageDescriptor({ ...valid, mime: "image/png", transform: "none" })).toMatchObject({
		mime: "image/png",
	});
	for (const transform of ["none", "original"] as const) {
		const webp = { ...valid, mime: "image/webp", transform } as const;
		expect(parseStageDescriptor(webp)).toEqual(webp);
	}
	for (const mime of ["image/png", "image/jpeg"])
		expect(parseStageDescriptor({ ...valid, mime, transform: "original" })).toMatchObject({
			mime,
			transform: "original",
		});
	for (const bad of [
		{ ...valid, mime: "image/png" },
		{ ...valid, mime: "image/webp", transform: "reencoded-rotation" },
		{ ...valid, revision: 1 },
		{ ...valid, width: 3000, height: 2000 },
		{ ...valid, transform: "rotated" },
		{ ...valid, extra: 1 },
		{ ...valid, draft: "draft" },
		{ ...valid, size: 0 },
		{ ...valid, deadline: 1.5 },
		Object.fromEntries(Object.entries(valid).filter(([key]) => key !== "transform")),
		null,
		[],
	])
		expect(parseStageDescriptor(bad)).toBeNull();
});

test("only a positive safe integer can bind a preparation to an image or WAV descriptor", () => {
	for (const [parse, stage] of [
		[parseStageDescriptor, valid],
		[parseWavStageDescriptor, { ...valid, mime: "audio/wav", transform: "none" }],
	] as const) {
		const numbered = { ...stage, generation: 7 };
		expect(parse(numbered)).toEqual(numbered);
		expect(parse({ ...numbered, extra: true })).toBeNull();
		for (const generation of [undefined, null, "7", false, 0, -1, 0.1, 2 ** 53, Infinity])
			expect(parse({ ...stage, generation })).toBeNull();
	}
});

test("a staged shape parses only as exactly two positive whole pixel counts (G15)", () => {
	expect(parseStageShape({ width: 3024, height: 4032 })).toEqual({ width: 3024, height: 4032 });
	for (const bad of [
		undefined,
		null,
		[3, 4],
		{ width: 0, height: 4 },
		{ width: 3, height: -4 },
		{ width: 1.5, height: 4 },
		{ width: "3", height: 4 },
		{ width: 3 },
		{ width: 3, height: 4, depth: 1 },
	])
		expect(parseStageShape(bad)).toBeNull();
});
