import { expect, test } from "bun:test";
import { musePairs } from "../../../../tests/fixtures/video/muse-pairs";
import { museComposers, museRatios } from "../media-catalog/toapis/video/muse";
import {
	chooseVideoOption,
	createDerivedVideoDraft,
	selectableValue,
	validateDerivedVideoDraft,
} from "./derived-video";
import { fitsLabelFrame } from "./frame-limits";
import { frameAt } from "./frame-shape";

const signed = "https://images.example.org/one?a=%2F+b#crop";
const defaults = { duration: 10, aspect_ratio: "16:9" };

test("Muse covers every duration and ratio exactly once", () => {
	expect(
		new Set(musePairs.map(({ duration, aspect_ratio }) => `${duration} ${aspect_ratio}`)).size,
	).toBe(90);
	expect(musePairs.filter(({ valid }) => valid)).toHaveLength(66);
	expect(musePairs.filter(({ valid }) => !valid)).toHaveLength(24);
	expect(museRatios).toEqual([
		"1:1",
		"16:9",
		"9:16",
		"4:3",
		"3:4",
		"3:2",
		"2:3",
		"5:4",
		"4:5",
		"21:9",
	]);
	for (const ratio of museRatios) {
		const [width, height] = ratio.split(":").map(Number);
		expect(fitsLabelFrame(frameAt("720p", width / height))).toBe(true);
	}
});

for (const row of museComposers) {
	const draft = createDerivedVideoDraft(row, " scene ", undefined, [signed]);
	const accepts = (change: object) => validateDerivedVideoDraft(row, { ...draft, ...change }).ok;
	test(`Muse ${row.key.operation} disables incompatible choices both ways and never changes duration`, () => {
		expect(draft.options).toEqual(defaults);
		for (const { duration, aspect_ratio, valid } of musePairs) {
			const short = { ...defaults, duration };
			const wide = { ...defaults, aspect_ratio };
			expect(selectableValue(row, short, "aspect_ratio", aspect_ratio)).toBe(valid);
			expect(selectableValue(row, wide, "duration", duration)).toBe(valid);
			const options = { duration, aspect_ratio };
			expect(accepts({ options })).toBe(valid);
			expect(chooseVideoOption(row, short, "aspect_ratio", aspect_ratio)).toEqual({
				options: valid ? options : short,
				changes: [],
			});
			expect(chooseVideoOption(row, wide, "duration", duration)).toEqual({
				options: valid ? options : wide,
				changes: [],
			});
		}
	});

	test(`Muse ${row.key.operation} requires a trimmed prompt and only the two explicit choices`, () => {
		const limit = "🎬".repeat(1000);
		expect(accepts({ prompt: ` ${limit} ` })).toBe(true);
		for (const prompt of [null, "", " ", `${limit}x`]) expect(accepts({ prompt })).toBe(false);
		for (const duration of [1, 11, 2.5, "10", null, undefined])
			expect(accepts({ options: { ...defaults, duration } })).toBe(false);
		for (const aspect_ratio of [null, "auto", "adaptive", "", undefined])
			expect(accepts({ options: { ...defaults, aspect_ratio } })).toBe(false);
		for (const extra of [
			"resolution",
			"quality",
			"audio",
			"seed",
			"size",
			"seconds",
			"duration_seconds",
			"n",
			"metadata",
			"disable_nsfw",
			"callback_url",
		])
			expect(accepts({ options: { ...defaults, [extra]: 1 } })).toBe(false);
		for (const change of [
			{ frames: [signed] },
			{ referenceVideo: signed },
			{ image_urls: [signed] },
			{ files: [] },
		])
			expect(accepts(change)).toBe(false);
	});
	if (!row.references) {
		test("Muse text accepts no reference slots", () => {
			for (const references of [[], [signed]]) expect(accepts({ references })).toBe(false);
		});
		continue;
	}
	test("Muse checks trimmed public HTTPS references in UTF-8 bytes and preserves repeats", () => {
		const prefix = "https://images.example.org/";
		const limit = `${prefix}${"x".repeat(2048 - prefix.length - 4)}🌸`;
		for (const count of [0, 1, 9, 10])
			expect(accepts({ references: Array(count).fill(signed) })).toBe(count === 1 || count === 9);
		for (const invalid of [
			"",
			"http://images.example.org/a",
			"https://user@images.example.org",
			"https://localhost/a",
			"https://127.0.0.1/a",
			"data:image/png;base64,AAAA",
			"file:///a",
			`${limit}x`,
			{ url: signed, role: "reference_image" },
		])
			expect(accepts({ references: [signed, invalid] })).toBe(false);
		expect(
			validateDerivedVideoDraft(row, {
				...draft,
				references: [` ${signed} `, ` ${limit} `, signed],
			}),
		).toEqual({
			ok: true,
			draft: { ...draft, prompt: "scene", references: [signed, limit, signed] },
		});
	});
}
