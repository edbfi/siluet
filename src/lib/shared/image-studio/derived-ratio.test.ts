// G15: the image edit's shape field follows reference 1, through the same filter `chooseOption`
// applies, and stays matched after other choices.
import { expect, test } from "bun:test";
import { queueRowFor } from "../media-catalog/image-queue";
import type { ImageQueueRow } from "../media-catalog/queue-row";
import { chooseOption, createDerivedDraft, linkLineFor, ratioFor } from "./derived";

const edit = (model: string) => {
	const row = queueRowFor({
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	});
	if (!row) throw new Error(`${model} has no edit row`);
	return row;
};
const start = (row: ImageQueueRow) => createDerivedDraft(row).options;
const match = (model: string, width: number, height: number, options?: Record<string, never>) => {
	const row = edit(model);
	return ratioFor(row, options ?? start(row), { width, height })?.value;
};

test("the closest offered ratio at each row's selected tier", () => {
	const cases: [string, number, number, string][] = [
		["nano-banana-2-edit", 3000, 2000, "3:2"],
		["gpt-image-1.5-edit", 3000, 2000, "1536x1024"],
		["nano-banana-2-edit", 2000, 3000, "2:3"],
		["gpt-image-1.5-edit", 2000, 3000, "1024x1536"],
		["nano-banana-2-edit", 2048, 2048, "1:1"],
		["nano-banana-2-edit", 6000, 1500, "21:9"],
		["grok-imagine-image-2.0", 6000, 1500, "16:9"],
		["grok-imagine-image-2.0", 3024, 4032, "2:3"],
		["gpt-image-1.5-edit", 3024, 4032, "1024x1536"],
		["nano-banana-2-edit", 1080, 1350, "4:5"],
		["grok-imagine-image-2.0", 1080, 1350, "2:3"],
	];
	for (const [model, width, height, expected] of cases)
		expect({ model, width, height, value: match(model, width, height) }).toEqual({
			model,
			width,
			height,
			value: expected,
		});
});

test("gpt-image-2-edit at 4K never yields 3:2, because chooseOption is the filter", () => {
	const row = edit("gpt-image-2-edit");
	expect(start(row).resolution).toBe("4K");
	// 3:2 would move 4K down to 2K; only 16:9, 9:16 and 21:9 keep 4K.
	expect(ratioFor(row, start(row), { width: 3000, height: 2000 })?.value).toBe("16:9");
	expect(
		ratioFor(row, { ...start(row), resolution: "2K" }, { width: 3000, height: 2000 })?.value,
	).toBe("3:2");
});

test("a follow value keeps its value; an undocumented auto loses only when the shape is known", () => {
	expect(match("minimax-h3-image", 3000, 2000)).toBe("auto");
	expect(match("ideogram-v4.6-edit", 3000, 2000)).toBe("auto");
	const mai = ratioFor(edit("mai-image-2.7"), start(edit("mai-image-2.7")), {
		width: 3,
		height: 2,
	});
	expect(mai).toEqual({ wire: "size", value: undefined, matched: true });
	// Auto lets the model choose. Only a known input shape supplies a concrete ratio.
	for (const model of [
		"nano-banana-pro-edit",
		"flux-3.1-image",
		"flux-3.1-image-fast",
		"muse-image-2",
	]) {
		const row = edit(model);
		expect(start(row).size).toBe("auto");
		expect(match(model, 3000, 2000)).toBe("3:2");
		expect(ratioFor(row, start(row), null)).toBeNull();
	}
});

test("matching is skipped while the size holds a tier or the tier has a verified entry", () => {
	// Seedream 4.5 and 5.0 Lite start on their 4K and 3K size tiers.
	expect(match("seedream-4.5-edit", 3000, 2000)).toBeUndefined();
	expect(match("seedream-5.0-lite-edit", 3000, 2000)).toBeUndefined();
	// Kling 4.0 at 8K returns to its verified 1:1, without matching.
	const kling = edit("kling-4.0-image");
	expect(ratioFor(kling, { resolution: "8K", size: "3:2" }, { width: 3000, height: 2000 })).toEqual(
		{
			wire: "size",
			value: "1:1",
			matched: false,
		},
	);
	expect(ratioFor(kling, { resolution: "4K", size: "1:1" }, { width: 3000, height: 2000 })).toEqual(
		{
			wire: "size",
			value: "3:2",
			matched: true,
		},
	);
});

test("with match, a re-rank or a cascade on the matched field is one change, from the original value", () => {
	const kling = edit("kling-4.0-image");
	const shape = { width: 3000, height: 2000 };
	const at4k = { resolution: "4K", size: "3:2" };
	// To 8K: the verified 1:1, announced once.
	const up = chooseOption(kling, at4k, "resolution", "8K", { wire: "size", shape });
	expect(up.options).toEqual({ resolution: "8K", size: "1:1" });
	expect(up.changes).toEqual([
		{ wire: "size", from: "3:2", to: "1:1", because: { wire: "resolution", value: "8K" } },
	]);
	// Back to 4K: matched again.
	const down = chooseOption(kling, up.options, "resolution", "4K", { wire: "size", shape });
	expect(down.options).toEqual({ resolution: "4K", size: "3:2" });
	expect(down.changes).toHaveLength(1);
	// Nothing moves: no entry.
	expect(chooseOption(kling, at4k, "resolution", "2K", { wire: "size", shape }).changes).toEqual(
		[],
	);
	// Without match, today's behaviour.
	expect(chooseOption(kling, at4k, "resolution", "8K").options).toEqual({
		resolution: "8K",
		size: "3:2",
	});
});

test("an unknown shape still returns a ratio the creator did not choose to the verified 1:1", () => {
	// Kling at 4K on a link, or a file that is staging, failed or unavailable: back to verified at 8K.
	const kling = edit("kling-4.0-image");
	const up = chooseOption(kling, { resolution: "4K", size: "3:2" }, "resolution", "8K", {
		wire: "size",
		shape: null,
	});
	expect(up.options).toEqual({ resolution: "8K", size: "1:1" });
	expect(up.changes).toEqual([
		{ wire: "size", from: "3:2", to: "1:1", because: { wire: "resolution", value: "8K" } },
	]);
	// Below 8K nothing is matched without a shape: the value stays.
	expect(
		chooseOption(kling, { resolution: "4K", size: "3:2" }, "resolution", "2K", {
			wire: "size",
			shape: null,
		}).options,
	).toEqual({ resolution: "2K", size: "3:2" });
});

test("a cascade that refuses the matched value moves to the next closest, as one entry", () => {
	const fixture = {
		...edit("nano-banana-2-edit"),
		combinations: [{ when: { resolution: "2K" }, refuses: { size: ["3:2"] } }],
	} as ImageQueueRow;
	const shape = { width: 3000, height: 2000 };
	const chosen = chooseOption(fixture, { resolution: "4K", size: "3:2" }, "resolution", "2K", {
		wire: "size",
		shape,
	});
	expect(chosen.options).toEqual({ resolution: "2K", size: "4:3" });
	expect(chosen.changes).toEqual([
		{ wire: "size", from: "3:2", to: "4:3", because: { wire: "resolution", value: "2K" } },
	]);
	// Without match the first allowed value takes it, as before.
	expect(
		chooseOption(fixture, { resolution: "4K", size: "3:2" }, "resolution", "2K").options.size,
	).toBe("1:1");
});

test("the link line shows on a closest-ratio row whose reference 1 is a link, unless matching is skipped", () => {
	const line =
		"Siluet does not open links, so it cannot match reference 1's shape. Choose the size yourself.";
	const link = { kind: "link" } as const;
	const kling = edit("kling-4.0-image");
	expect(linkLineFor(kling, { resolution: "4K", size: "1:1" }, link)).toBe(line);
	// At 8K the tier has a verified entry, so nothing is matched and nothing is said.
	expect(linkLineFor(kling, { resolution: "8K", size: "1:1" }, link)).toBe("");
	// Seedream 4.5's size holds its 4K tier; once a ratio is chosen it shows.
	const seedream = edit("seedream-4.5-edit");
	expect(start(seedream).size).toBe("4K");
	expect(linkLineFor(seedream, { size: "4K" }, link)).toBe("");
	expect(linkLineFor(seedream, { size: "3:2" }, link)).toBe(line);
	// Never for an empty slot, a local file, or a follow row.
	expect(linkLineFor(kling, { resolution: "4K", size: "1:1" }, { kind: "empty" })).toBe("");
	expect(
		linkLineFor(
			kling,
			{ resolution: "4K", size: "1:1" },
			{ kind: "file", file: "a", shape: null, failed: true },
		),
	).toBe("");
	const minimax = edit("minimax-h3-image");
	expect(linkLineFor(minimax, start(minimax), link)).toBe("");
});

test("the Kling series matches a local reference 1 as the Kling edit does, and keeps its verified 1:1 at 8K (S9)", () => {
	const series = queueRowFor({
		provider: "poyo",
		model: "kling-4.0-image",
		route: "POST /api/generate/submit",
		operation: "sequential-image-set",
	});
	if (!series) throw new Error("The Kling series has no row.");
	const kling = edit("kling-4.0-image");
	const shape = { width: 3000, height: 2000 };
	// A new series starts on 8K at the verified 1:1, as the edit does (G16).
	expect(start(series)).toMatchObject({ resolution: "8K", size: "1:1" });
	for (const options of [
		{ resolution: "8K", size: "3:2" },
		{ resolution: "4K", size: "1:1" },
		{ resolution: "2K", size: "auto" },
	])
		expect(ratioFor(series, { ...options, n: 2 }, shape)).toEqual(ratioFor(kling, options, shape));
	expect(ratioFor(series, { resolution: "2K", size: "1:1", n: 2 }, shape)).toEqual({
		wire: "size",
		value: "3:2",
		matched: true,
	});
	const link = { kind: "link" } as const;
	expect(linkLineFor(series, { resolution: "4K", size: "1:1", n: 2 }, link)).toBe(
		"Siluet does not open links, so it cannot match reference 1's shape. Choose the size yourself.",
	);
	expect(linkLineFor(series, { resolution: "8K", size: "1:1", n: 2 }, link)).toBe("");
});

test.each(["wan-2.7-image", "wan-2.7-image-pro"])(
	"%s matches a local first reference even at a smaller area",
	(model) => {
		const row = edit(model);
		expect(match(model, 1, 1)).toBe("1024x1024");
		expect(match(model, 3, 4)).toBe("768x1024");
		expect(match(model, 4, 3)).toBe("1024x768");
		expect(match(model, 9, 16)).toBe("576x1024");
		expect(match(model, 16, 9)).toBe("1024x576");
		expect(ratioFor(row, start(row), null)).toBeNull();
		expect(linkLineFor(row, start(row), { kind: "link" })).toContain("Siluet does not open links");
	},
);
