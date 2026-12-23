// Fields left out by mode (G10a D15): a non-optional field that one mode sends and another omits.
// Poyo.ai has no such fields. The table below pins the ToAPIs cases.
import { describe, expect, test } from "bun:test";
import { toapisQueueRows } from "../../../../scripts/media-catalog/toapis-derive";
import { combinationApplies, matchLabel, refusedBy } from "../media-catalog/combination";
import { isCustomSizeMatch } from "../media-catalog/custom-size";
import { geminiOutput } from "../media-catalog/gemini-output";
import { poyoQueueRows as queueRows } from "../media-catalog/image-queue";
import type {
	ComposerRow,
	QueueCombination,
	QueueField,
	ValueMatch,
} from "../media-catalog/queue-row";
import {
	chooseOption,
	createDerivedDraft,
	fieldLabel,
	leftOutLine,
	resetAnnouncement,
	validateDerivedDraft,
} from "./derived";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const toapis = toapisQueueRows();
const toapisRow = (model: string) => toapis.find((row) => row.key.model === model) as ComposerRow;
const prompt = "A lantern on a quiet canal";
const anyValue = (matches: readonly ValueMatch[] | undefined) =>
	!!matches?.some((match) => matchLabel(match) === "any value");
const candidates = (field: QueueField): Json[] =>
	field.kind === "boolean" ? [true, false] : [...(field.values ?? [])];
const valid = (row: ComposerRow, options: Record<string, Json>) =>
	validateDerivedDraft(row, {
		...createDerivedDraft(row, prompt),
		options,
		...(row.references?.min && {
			references: [{ kind: "url", url: "https://example.com/ref.png" }],
		}),
	});

test("a Gemini method belongs to one category and clears with its threshold", () => {
	const row = toapisRow("gemini-3.1-flash-image-official");
	const threshold = "metadata.safetySettings.HARM_CATEGORY_HATE_SPEECH.threshold";
	const method = "metadata.safetySettings.HARM_CATEGORY_HATE_SPEECH.method";
	const other = {
		...createDerivedDraft(row, prompt).options,
		"metadata.safetySettings.HARM_CATEGORY_HARASSMENT.threshold": "OFF",
		"metadata.safetySettings.HARM_CATEGORY_HARASSMENT.method": "PROBABILITY",
	};
	const chosen = { ...other, [threshold]: "BLOCK_NONE", [method]: "SEVERITY" };
	expect(valid(row, chosen).ok).toBe(true);
	expect(valid(row, { ...other, [method]: "SEVERITY" }).ok).toBe(false);
	expect(chooseOption(row, chosen, threshold, "OFF").options).toEqual({
		...chosen,
		[threshold]: "OFF",
	});
	const cleared = chooseOption(row, chosen, threshold, undefined);
	expect(cleared.options).toStrictEqual(other);
	expect(cleared.changes.map(resetAnnouncement)).toEqual(["Hate speech method cleared."]);
	expect(chooseOption(row, cleared.options, threshold, "OFF").options).toEqual({
		...other,
		[threshold]: "OFF",
	});
});

test("leaving JPEG clears even zero or unfinished quality and returning starts blank", () => {
	const row = toapisRow("gemini-3.1-flash-image-official");
	const start = createDerivedDraft(row, prompt).options;
	expect(start[geminiOutput.mime]).toBe("image/png");
	const jpeg = chooseOption(row, start, geminiOutput.mime, "image/jpeg").options;
	expect(jpeg[geminiOutput.quality]).toBeUndefined();
	for (const quality of [0, 100, "1.0000000000000001", "1e-400"]) {
		const chosen = { ...jpeg, [geminiOutput.quality]: quality };
		expect(valid(row, chosen).ok).toBe(typeof quality === "number");
		for (const mime of ["image/png", "image/webp"]) {
			expect(valid(row, { ...chosen, [geminiOutput.mime]: mime }).ok).toBe(false);
			const reset = chooseOption(row, chosen, geminiOutput.mime, mime);
			expect(reset.options).toEqual({ ...start, [geminiOutput.mime]: mime });
			expect(reset.changes.map(resetAnnouncement)).toEqual(["JPEG quality cleared."]);
			expect(chooseOption(row, reset.options, geminiOutput.mime, "image/jpeg").options).toEqual(
				jpeg,
			);
		}
	}
});

describe("Poyo.ai's rows leave out no field by mode", () => {
	const customSamples = [
		"1024x1024",
		"1536x1024",
		"4096x4096",
		"512x512",
		"2048x1152",
		"8192x8192",
	];
	/** Every reachable assignment of the fields a row's combinations name in `when`. */
	function assignments(row: ComposerRow) {
		const wires = [...new Set(row.combinations.flatMap(({ when }) => Object.keys(when)))];
		let all: Record<string, Json>[] = [{}];
		for (const wire of wires) {
			const field = row.fields.find((candidate) => candidate.wire === wire);
			if (!field) continue;
			const values: (Json | undefined)[] = [
				...(field.kind === "boolean" ? [true, false] : (field.values ?? [])),
				...(field.kind === "integer" ? [field.min ?? 0, field.max ?? 0] : []),
				...(field.custom ? customSamples : []),
				...(field.optional ? [undefined] : []),
			];
			all = all.flatMap((options) =>
				values.map((value) => (value === undefined ? options : { ...options, [wire]: value })),
			);
		}
		return all;
	}

	test("every outright refusal is on an optional field, and no combination reads or refuses a boolean", () => {
		for (const row of queueRows)
			for (const combination of row.combinations) {
				for (const [wire, refused] of Object.entries(combination.refuses)) {
					const field = row.fields.find((candidate) => candidate.wire === wire);
					if (anyValue(refused))
						expect([row.key.model, wire, field?.optional]).toEqual([row.key.model, wire, true]);
					expect([row.key.model, wire, field?.kind]).not.toEqual([row.key.model, wire, "boolean"]);
				}
				for (const wire of Object.keys(combination.when))
					expect(row.fields.find((field) => field.wire === wire)?.kind).not.toBe("boolean");
			}
	});

	test("no reachable assignment refuses every value of a non-optional field", () => {
		let reached = 0;
		for (const row of queueRows)
			for (const options of assignments(row)) {
				reached++;
				const refused = (wire: string) =>
					row.combinations
						.filter((combination) => combinationApplies(combination, options))
						.flatMap((combination) => combination.refuses[wire] ?? []);
				for (const field of row.fields.filter((candidate) => !candidate.optional)) {
					const values = candidates(field);
					if (!values.length) continue;
					expect([
						row.key.model,
						field.wire,
						values.every((value) => refusedBy(refused(field.wire), value)),
					]).toEqual([row.key.model, field.wire, false]);
				}
			}
		expect(reached).toBeGreaterThan(500);
	});

	const poyo = (model: string) =>
		queueRows.find(
			(row) => row.key.model === model && row.key.operation === "text-to-image",
		) as ComposerRow;

	test("png then jpeg leaves gpt-image-2.6-flare's optional compression out", () => {
		const row = poyo("gpt-image-2.6-flare");
		const start = createDerivedDraft(row).options;
		const png = chooseOption(
			row,
			{ ...start, output_format: "jpeg", output_compression: 80 },
			"output_format",
			"png",
		);
		expect(png.options.output_compression).toBeUndefined();
		const jpeg = chooseOption(row, png.options, "output_format", "jpeg");
		expect(jpeg.options.output_compression).toBeUndefined();
		expect(jpeg.changes).toEqual([]);
	});

	test("clearing an optional field removes it alone, and a boolean toggle changes nothing else", () => {
		let booleans = 0;
		for (const row of queueRows) {
			const start = createDerivedDraft(row).options;
			for (const field of row.fields) {
				if (field.optional) {
					const value = field.values?.[0] ?? field.min ?? 1;
					const options = { ...start, [field.wire]: value as Json };
					const cleared = chooseOption(row, options, field.wire, undefined);
					const { [field.wire]: _gone, ...rest } = options;
					expect(cleared).toEqual({ options: rest, changes: [] });
				}
				if (field.kind === "boolean") {
					booleans++;
					expect(chooseOption(row, start, field.wire, !start[field.wire]).changes).toEqual([]);
				}
			}
		}
		// Ten with Nano Banana 3's web search on its text and edit (2026-12-10).
		expect(booleans).toBe(10);
	});
});

describe("ToAPIs rows leave a field out by mode and restore it after (R7.3)", () => {
	/** A valid sample of a custom-size matcher within each page's range. */
	const customSample = (model: string) =>
		model.startsWith("doubao-seedream") ? "2560x1440" : "1536x1024";
	type Case = { row: ComposerRow; field: string; combination: QueueCombination };
	const cases: Case[] = toapis.flatMap((row) =>
		row.combinations.flatMap((combination) =>
			Object.entries(combination.refuses)
				.filter(
					([wire, refused]) =>
						anyValue(refused) && !row.fields.find((field) => field.wire === wire)?.optional,
				)
				.map(([field]) => {
					// The table builder fails loudly on a combination it cannot enter by one choice.
					if (Object.keys(combination.when).length !== 1)
						throw new Error(`${row.key.model} ${field}: a when with more than one entry`);
					return { row, field, combination };
				}),
		),
	);

	test("the table is pinned: 14 (ID, field) pairs on 9 IDs", () => {
		const pairs = [...new Set(cases.map(({ row, field }) => `${row.key.model} ${field}`))].sort();
		expect(pairs).toEqual(
			[
				"doubao-seedream-5-0 metadata.resolution",
				...[
					"gpt-image-2.5-flare-official",
					"gpt-image-2.5-sunburst-official",
					"gpt-image-2.6-flare-official",
					"gpt-image-2.6-sunburst-official",
				].flatMap((model) => [`${model} output_compression`, `${model} resolution`]),
				"minimax-h3-image aspect_ratio",
				"minimax-h3-image resolution",
				"muse-image-2 resolution",
				"qwen-image-3.0 resolution",
				"qwen-image-3.0-pro resolution",
			].sort(),
		);
		expect(new Set(cases.map(({ row }) => row.key.model)).size).toBe(9);
	});

	for (const { row, field, combination } of cases) {
		const { model, operation } = row.key;
		const [[whenWire, match]] = Object.entries(combination.when);
		test(`${model} ${operation}: ${field} leaves with ${whenWire} ${JSON.stringify(match)} and returns after`, () => {
			let options = createDerivedDraft(row, prompt).options;
			const whenField = row.fields.find((candidate) => candidate.wire === whenWire) as QueueField;
			const target = isCustomSizeMatch(match) ? customSample(model) : (match as Json);
			// Start outside the mode: choose another listed value the combination does not name.
			if (combinationApplies(combination, options)) {
				const other = (whenField.values ?? []).find(
					(value) => !combinationApplies(combination, { [whenWire]: value }),
				);
				options = chooseOption(row, options, whenWire, other as Json).options;
			}
			const before = options[whenWire];
			const held = options[field];
			expect(held).toBeDefined();
			// Enter the mode.
			const entered = chooseOption(row, options, whenWire, target);
			expect(entered.options[field]).toBeUndefined();
			expect(valid(row, entered.options).ok).toBe(true);
			expect(leftOutLine(row, entered.options, field)).toBe(
				isCustomSizeMatch(match)
					? "Left out with a custom size"
					: `Left out with a ${String(target)} ${fieldLabel(whenWire)}`,
			);
			const leaving = entered.changes.find((change) => change.wire === field);
			expect(leaving && resetAnnouncement(leaving)).toContain("left out");
			// Leave it: the field holds again what it held just before entering.
			const left = chooseOption(row, entered.options, whenWire, before);
			expect(left.options[field]).toEqual(held);
			const back = left.changes.find((change) => change.wire === field);
			const label = fieldLabel(field).replace(/^./, (first) => first.toUpperCase());
			expect(back && resetAnnouncement(back)).toBe(`${label} restored to ${String(held)}.`);
		});
	}
});

describe("clearing, booleans and validation after collecting (R6.1–R6.3, B-C9)", () => {
	const h3 = () => toapisRow("minimax-h3-image");

	test("H3 cleared from a custom size to its model default restores resolution and aspect ratio", () => {
		const row = h3();
		const pixels = chooseOption(row, createDerivedDraft(row).options, "size", "1536x1024").options;
		expect(pixels.resolution).toBeUndefined();
		const cleared = chooseOption(row, pixels, "size", undefined);
		expect(cleared.options).toMatchObject({ resolution: "4K", aspect_ratio: "auto" });
		expect(cleared.options.size).toBeUndefined();
		expect(cleared.changes.map(resetAnnouncement).sort()).toEqual([
			"Aspect ratio restored to auto.",
			"Resolution restored to 4K.",
		]);
		for (const change of cleared.changes)
			expect(resetAnnouncement(change)).not.toContain("undefined");
	});

	test("a non-optional field cannot be cleared, and Qwen's size is one", () => {
		const qwen = toapisRow("qwen-image-3.0");
		expect(() => chooseOption(qwen, createDerivedDraft(qwen).options, "size", undefined)).toThrow(
			"not optional",
		);
		expect(() =>
			chooseOption(h3(), createDerivedDraft(h3()).options, "resolution", undefined),
		).toThrow("not optional");
		const { size: _size, ...without } = createDerivedDraft(qwen).options;
		const refused = valid(qwen, without);
		expect(refused.ok).toBe(false);
		expect(refused.ok ? {} : refused.errors).toHaveProperty("size");
	});

	test("a refused boolean resets to false and says it turned off (R6.2)", () => {
		const row = h3();
		const fixed = {
			...createDerivedDraft(row).options,
			aspect_ratio: "16:9",
			disable_prompt_enhanced: true,
		};
		const auto = chooseOption(row, fixed, "aspect_ratio", "auto");
		expect(auto.options.disable_prompt_enhanced).toBe(false);
		expect(auto.changes.map(resetAnnouncement)).toEqual([
			"Disable prompt enhanced turned off: this model does not offer it with a auto aspect ratio.",
		]);
		// From pixels with prompt enhancement disabled, clearing to tier mode restores both fields,
		// and the restored auto ratio turns it off.
		const pixels = chooseOption(row, createDerivedDraft(row).options, "size", "1536x1024").options;
		const disabled = chooseOption(row, pixels, "disable_prompt_enhanced", true).options;
		expect(disabled.disable_prompt_enhanced).toBe(true);
		const tier = chooseOption(row, disabled, "size", undefined);
		expect(tier.options).toMatchObject({
			resolution: "4K",
			aspect_ratio: "auto",
			disable_prompt_enhanced: false,
		});
		expect(tier.changes.map(resetAnnouncement)).toContain(
			"Disable prompt enhanced turned off: this model does not offer it with a auto aspect ratio.",
		);
	});

	test("omissions are judged against the whole draft (R6.3) and a field missing for another reason stays missing (B-C9)", () => {
		const seedream = toapisRow("doubao-seedream-5-0");
		const start = createDerivedDraft(seedream).options;
		const { "metadata.resolution": _tier, ...noTier } = start;
		expect(valid(seedream, { ...noTier, size: "3K" }).ok).toBe(true);
		const ratio = valid(seedream, { ...noTier, size: "1:1" });
		expect(ratio.ok ? {} : ratio.errors).toHaveProperty(["metadata.resolution"]);
		const gpt = toapisRow("gpt-image-2.6-flare-official");
		const jpeg = chooseOption(
			gpt,
			createDerivedDraft(gpt).options,
			"output_format",
			"jpeg",
		).options;
		const { output_compression: _compression, ...missing } = jpeg;
		const unrelated = chooseOption(gpt, missing, "quality", "high");
		expect(unrelated.options.output_compression).toBeUndefined();
		const named = valid(gpt, unrelated.options);
		expect(named.ok ? {} : named.errors).toHaveProperty("output_compression");
	});
});

describe("a custom size still being typed counts as custom (R7.2, final revision 1)", () => {
	const h3 = () => toapisRow("minimax-h3-image");
	const typing = () => {
		const { resolution: _r, aspect_ratio: _a, ...rest } = createDerivedDraft(h3()).options;
		return { ...rest, size: "1536x" };
	};

	test("clearing a half-typed H3 size restores both fields and announces them", () => {
		const cleared = chooseOption(h3(), typing(), "size", undefined);
		expect(cleared.options).toMatchObject({ resolution: "4K", aspect_ratio: "auto" });
		expect(cleared.changes.map(resetAnnouncement).sort()).toEqual([
			"Aspect ratio restored to auto.",
			"Resolution restored to 4K.",
		]);
	});

	test("Seedream 5.0 from an empty custom box back to 1:1 restores its 3K tier", () => {
		const row = toapisRow("doubao-seedream-5-0");
		const { "metadata.resolution": _tier, ...rest } = createDerivedDraft(row).options;
		const back = chooseOption(row, { ...rest, size: "" }, "size", "1:1");
		expect(back.options["metadata.resolution"]).toBe("3K");
		expect(back.changes.map(resetAnnouncement)).toEqual(["Resolution restored to 3K."]);
	});

	test("while H3's size is half-typed both fields read left out, and an unrelated choice restores neither", () => {
		expect(leftOutLine(h3(), typing(), "resolution")).toBe("Left out with a custom size");
		expect(leftOutLine(h3(), typing(), "aspect_ratio")).toBe("Left out with a custom size");
		const unrelated = chooseOption(h3(), typing(), "output_format", "png");
		expect(unrelated.options.resolution).toBeUndefined();
		expect(unrelated.options.aspect_ratio).toBeUndefined();
	});

	test("Review refuses a half-typed size by its own error alone", () => {
		const h3Errors = valid(h3(), typing());
		expect(h3Errors.ok ? [] : Object.keys(h3Errors.errors)).toEqual(["size"]);
		const seedream = toapisRow("doubao-seedream-5-0");
		const { "metadata.resolution": _tier, ...rest } = createDerivedDraft(seedream).options;
		const empty = valid(seedream, { ...rest, size: "" });
		expect(empty.ok ? [] : Object.keys(empty.errors)).toEqual(["size"]);
	});

	test("a field left out by a listed value names that value and its field", () => {
		const gpt = toapisRow("gpt-image-2.5-flare-official");
		expect(leftOutLine(gpt, createDerivedDraft(gpt).options, "output_compression")).toBe(
			"Left out with a png output format",
		);
		expect(leftOutLine(gpt, createDerivedDraft(gpt).options, "resolution")).toBe("");
	});
});
