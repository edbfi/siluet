import { expect, test } from "bun:test";
import { composerRow } from "../../../../../scripts/media-catalog/queue";
import { c2QualificationFixture } from "../../../../../tests/fixtures/video/c2-qualification";
import {
	chooseVideoOption,
	createDerivedVideoDraft,
	selectableValue,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { c2BodyMatches, c2Key, c2Projection } from "./c2-qualification";

const { held, qualified, qualification: current, literal } = c2QualificationFixture();
const { pins } = current;
const projected = composerRow(qualified);
const draft = createDerivedVideoDraft(projected, "A green lantern");
const offered = { aspect_ratio: "16:9", resolution: "1080p", duration: 4, generate_audio: false };

test("C2 requires the exact operation, row, reviewed sources and issued profile", () => {
	expect(c2Projection(held)).toEqual(held);
	expect(c2Projection(held, { ...current, contradiction: literal.contract })).toEqual(held);
	expect(createDerivedVideoDraft(literal).options).toEqual(createDerivedVideoDraft(held).options);
	expect(createDerivedVideoDraft(held).options).toEqual({
		...offered,
		resolution: "720p",
		aspect_ratio: "21:9",
	});
	expect(qualified.contract).not.toBe(held.contract);
	expect(JSON.stringify(projected)).not.toContain(qualified.contract);
	expect(JSON.stringify(projected)).not.toContain(pins.host);
	expect(draft.options).toEqual(offered);
	expect(c2Projection(held, { pins, issuers: [] })).toEqual(held);
	for (const source of Object.keys(pins))
		expect(c2Projection(held, { ...current, pins: { ...pins, [source]: "f".repeat(64) } })).toEqual(
			held,
		);
	for (const row of [
		{ ...held, contract: "a".repeat(64) },
		{ ...held, save: { seconds: 29, basis: "provider" as const, quote: "" } },
		{ ...held, key: { ...c2Key, model: "seedance-2" } },
		{ ...held, key: { ...c2Key, operation: "first-frame-to-video" as const } },
		{
			...held,
			key: { ...c2Key, provider: "toapis" as const, route: "POST /v1/videos/generations" as const },
		},
	])
		expect(c2Projection(row, current)).toEqual(row);
});

test("C2 offers only one of the 54 settings and no other 1080p or 4K ratio", () => {
	for (const resolution of ["1080p", "4k"])
		for (const aspect_ratio of ["16:9", "21:9", "9:16", "auto", "4:3", "3:4", "1:1"])
			for (let duration = 4; duration <= 30; duration++)
				for (const generate_audio of [true, false]) {
					const options = { resolution, aspect_ratio, duration, generate_audio };
					expect(validateDerivedVideoDraft(qualified, { ...draft, options }).ok).toBe(
						resolution === "1080p" && aspect_ratio === "16:9" && duration === 4 && !generate_audio,
					);
				}
});

test("a duration, audio or ratio choice keeps that choice and falls back until 1080p is explicitly restored", () => {
	for (const [wire, value] of [
		["duration", 5],
		["generate_audio", true],
		["aspect_ratio", "21:9"],
	] as const) {
		expect(selectableValue(projected, offered, wire, value)).toBe(true);
		const changed = chooseVideoOption(projected, offered, wire, value);
		expect(changed.options).toEqual({ ...offered, [wire]: value, resolution: "720p" });
		expect(changed.changes).toEqual([{ wire: "resolution", from: "1080p", to: "720p" }]);
		const remembered = JSON.parse(JSON.stringify(changed.options));
		expect(validateDerivedVideoDraft(qualified, { ...draft, options: remembered }).ok).toBe(true);
		expect(selectableValue(projected, remembered, "resolution", "1080p")).toBe(false);
		expect(chooseVideoOption(projected, remembered, "resolution", "1080p")).toEqual({
			options: remembered,
			changes: [],
		});
		const reset = chooseVideoOption(projected, remembered, wire, offered[wire]).options;
		expect(reset.resolution).toBe("720p");
		expect(selectableValue(projected, reset, "resolution", "1080p")).toBe(true);
		expect(chooseVideoOption(projected, reset, "resolution", "1080p").options).toEqual(offered);
	}
});

test("the C2 wire binds numeric duration, explicit audio off and only the five validated inputs", () => {
	const input = { prompt: draft.prompt, ...offered };
	const body = { model: c2Key.model, input };
	expect(c2BodyMatches(body, false)).toBe(true);
	expect(c2BodyMatches(body, true)).toBe(false);
	const { generate_audio: _audio, ...omitted } = input;
	for (const change of [
		omitted,
		{ ...input, duration: "4" },
		{ ...input, generate_audio: "false" },
		{ ...input, enable_safety_checker: false },
		{ ...input, seed: 1 },
		{ ...input, output_format: "mp4" },
		{ ...input, reference_video_urls: ["https://cdn.example.net/a.mp4"] },
	])
		expect(c2BodyMatches({ ...body, input: change }, false)).toBe(false);
});
