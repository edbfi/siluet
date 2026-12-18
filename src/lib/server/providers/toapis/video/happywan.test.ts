import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { videoVerifiedOperations } from "../../../../shared/media-catalog/derived-verified";
import { happyWanComposers, isHappyWanKey } from "../../../../shared/media-catalog/happywan";
import { manyReferencesClass } from "../../../../shared/media-catalog/review-evidence";
import { miniImageAudioKey } from "../../../../shared/media-catalog/toapis-video-rows";
import { videoQueueRowFor } from "../../../../shared/media-catalog/video-queue";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { countNoteProblem } from "../count-notes";
import { toapisVideoQueueRowFor } from "../video-rows";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import {
	happyWanCandidateFor,
	happyWanCandidates,
	happyWanEvidenceProblem,
	happyWanReferenceBodyProblem,
} from "./happywan";

const first = "https://first.example.com/a?Sig=z%2f+1#keep";
const last = "https://last.example.com/b?Sig=z%2F#crop";
const page = "ba08391f4efbaf40d0764da658b373a081f4a41084c0b73ed9a1fdf522dc6a56";
const digest = (descriptor: unknown) =>
	createHash("sha256").update(canonicalJson(descriptor)).digest("hex");

test("HappyWan admits only the eight reviewed keys in Queue and the composer", () => {
	expect(happyWanCandidates).toHaveLength(8);
	for (const { key } of happyWanComposers) {
		expect(videoQueueRowFor(key)?.key).toEqual(key);
		expect(toapisVideoQueueRowFor(key)).toEqual(happyWanCandidateFor(key));
		expect(happyWanCandidateFor(key)?.key).toEqual(key);
		expect(
			happyWanCandidateFor({ ...key, provider: "poyo", route: "POST /api/generate/submit" }),
		).toBeUndefined();
	}
});

test("HappyWan and mixed Mini require Standard’s qualification for more than ten references", () => {
	const standard = videoVerifiedOperations.find(
		({ key }) =>
			key.provider === "toapis" &&
			key.model === "happywan" &&
			key.operation === "multimodal-reference-to-video",
	);
	if (!standard) throw Error("Missing Standard qualification");
	const { classes } = standard;
	try {
		Object.assign(standard, { classes: classes.filter((value) => value !== manyReferencesClass) });
		const mixed = toapisVideoQueueRowFor(miniImageAudioKey);
		if (!mixed) throw Error("Mini still qualifies for up to ten links");
		expect(mixed.references?.max).toBe(10);
		const draft = createDerivedVideoDraft(mixed, "Play a melody.");
		for (const images of [7, 8, 9]) {
			const references = [...Array(images).fill(first), last, last, last];
			expect(validateDerivedVideoDraft(mixed, { ...draft, references, audioCount: 3 }).ok).toBe(
				images === 7,
			);
		}
		for (const row of happyWanCandidates) {
			const current = toapisVideoQueueRowFor(row.key);
			if (row.references) expect(current).toBeUndefined();
			else expect(current).toBeDefined();
		}
	} finally {
		Object.assign(standard, { classes });
	}
});

test("HappyWan refuses unchanged descriptors when a source is re-pinned", () => {
	const row = happyWanCandidates.find(({ key }) => key.model === "happywan");
	if (!row) throw Error("Missing Standard model");
	const generation = inventory.text.find((entry) => entry.model === row.key.model);
	if (!generation) throw new Error("Missing generation page");
	// Synchronous checks only. Restore each shared source before changing the next.
	expect(countNoteProblem(row, "a".repeat(64))).toBeString();
	for (const source of [generation, sources.pages.catalog]) {
		const previous = source.sha256;
		try {
			source.sha256 = "a".repeat(64);
			expect(happyWanCandidateFor(row.key)).toBeUndefined();
			expect(toapisVideoQueueRowFor(miniImageAudioKey)?.references?.max).toBe(10);
			for (const { key } of happyWanCandidates) {
				if (source === generation && key.model !== row.key.model)
					expect(toapisVideoQueueRowFor(key)).toBeDefined();
				else expect(toapisVideoQueueRowFor(key)).toBeUndefined();
			}
		} finally {
			source.sha256 = previous;
		}
	}
});

test("the reviewed generation page must be unique and remain on the unified route", () => {
	const original = inventory.text;
	const entry = original.find(({ model }) => model === "happywan");
	if (!entry) throw Error("Missing generation page");
	const other = original.filter((row) => row !== entry);
	try {
		for (const changes of [
			[entry, entry],
			[
				{
					...entry,
					source: "https://docs.toapis.com/docs/en/api-reference/videos/dashscope/video-synthesis",
				},
			],
			[{ ...entry, redirect: entry.source }],
			[{ ...entry, accessed: "2026-12-13" }],
		]) {
			Object.assign(inventory, { text: [...other, ...changes] });
			for (const { key } of happyWanCandidates)
				expect(!!happyWanCandidateFor(key)).toBe(key.model === "happywan-prime");
		}
	} finally {
		inventory.text = original;
	}
});

test("a stale page or status pin invalidates the signed HappyWan notes", () => {
	const row = happyWanCandidates.find(
		({ key }) => key.operation === "first-and-last-frame-to-video",
	);
	if (!row) throw new Error("Missing paired HappyWan frames.");
	const { contract: _, ...rest } = row;
	for (const [field, reason] of [
		["countNote", "output count"],
		["recoveryNote", "task recovery rules"],
		["ratioNote", "frame ratio requirements"],
	] as const) {
		const note = row[field];
		for (const replacement of [
			{ ...note, page: "a".repeat(64) },
			...(field === "ratioNote" ? [] : [{ ...note, statusGuide: "b".repeat(64) }]),
		]) {
			const descriptor = { ...rest, [field]: replacement };
			expect(happyWanEvidenceProblem({ ...descriptor, contract: digest(descriptor) })).toContain(
				reason,
			);
		}
	}
});

for (const row of happyWanCandidates) {
	const { key, contract, ...rest } = row;
	const name = `${key.model} ${key.operation}`;
	test(`${name} binds its pins independently, including its frame interpretation`, () => {
		expect(contract).toBe(digest({ key, ...rest }));
		expect(row.page).toEqual({
			sha256: page,
			accessed: "2026-12-18",
		});
		expect(row.catalog).toBe("4e4aae7dec26420bdaef350f9c51c6ac614717cca9c3b028a184473da3b3f3b9");
		expect(row.countNote).toMatchObject({ key, page, statusGuide: videoStatusGuide.sha256 });
		expect(row.recoveryNote).toMatchObject({ key, page, statusGuide: videoStatusGuide.sha256 });
		expect(happyWanEvidenceProblem(row)).toBeNull();
		expect(row.recorded.find(({ wire }) => wire === "dynamic_range")).toMatchObject({
			default: "sdr",
			values: key.model === "happywan-prime" ? ["sdr", "hdr"] : ["sdr"],
			reason: "held",
		});
		expect(
			isHappyWanKey({
				...key,
				route: "POST /v1/dashscope/api/v1/services/aigc/video-generation/video-synthesis",
			}),
		).toBe(false);
		if (row.frames) {
			expect(row.ratioNote).toMatchObject({ key, page, lines: [88, 94, 207, 218] });
		} else if (row.references) {
			for (const field of ["countNote", "recoveryNote", "ratioNote", "mediaNote"] as const) {
				const note = row[field];
				expect(note).toMatchObject({
					key,
					page,
					statusGuide: videoStatusGuide.sha256,
					reviewed: "2026-12-18",
				});
				for (const replacement of [
					undefined,
					{ ...note, key: { ...key, model: "other" } },
					{ ...note, page: "a".repeat(64) },
					{ ...note, statusGuide: "b".repeat(64) },
				]) {
					const descriptor = { key, ...rest, [field]: replacement };
					expect(
						happyWanEvidenceProblem({ ...descriptor, contract: digest(descriptor) }),
					).toBeString();
				}
			}
		} else expect(row.ratioNote).toBeUndefined();
	});
	test(`${name} sends one exact body without a business ID`, () => {
		const framed = !!row.frames;
		const paired = key.operation === "first-and-last-frame-to-video";
		const images = [
			{ url: first, role: "first_frame" },
			...(paired ? [{ url: last, role: "last_frame" }] : []),
		];
		if (row.references) {
			const url = "http://audio.example.com/a.wav?Sig=v%2B#cue";
			for (const cell of row.cells.offered)
				for (const audio of [true, false])
					for (const guidance of [true, false]) {
						const value = createDerivedVideoDraft(
							row,
							guidance ? " Image 2, Audio 1 " : " ",
							undefined,
							[` ${first} `, last, first],
						);
						const draft = {
							...value,
							options: { ...value.options, ...cell, audio },
							...(guidance && { referenceAudio: ` ${url} ` }),
						};
						const result = validateDerivedVideoDraft(row, draft);
						if (!result.ok) throw Error(JSON.stringify(result.errors));
						const body = buildToapisDerivedVideoBody(row, result.draft);
						expect(happyWanReferenceBodyProblem(row, body, result.draft)).toBeFalse();
						expect<Record<string, unknown>>(body).toEqual({
							model: key.model,
							...cell,
							duration: 5,
							audio,
							watermark: false,
							reference_task_type: "reference",
							output_format: "mp4",
							return_last_frame: false,
							disable_nsfw: false,
							reference_images: [first, last, first],
							...(guidance && {
								prompt: "Image 2, Audio 1",
								audio_with_roles: [{ url, role: "reference_audio" }],
							}),
						});
					}
		} else
			for (const prompt of framed ? ["   ", " scene "] : [" scene "]) {
				const draft = createDerivedVideoDraft(row, prompt, [` ${first} `, last]);
				const result = validateDerivedVideoDraft(row, draft);
				if (!result.ok) throw new Error(JSON.stringify(result.errors));
				expect<Record<string, unknown>>(buildToapisDerivedVideoBody(row, result.draft)).toEqual({
					model: key.model,
					...(prompt.trim() && { prompt: "scene" }),
					reference_task_type: "auto",
					duration: 5,
					resolution: "1080p",
					ratio: "16:9",
					audio: true,
					watermark: false,
					output_format: "mp4",
					return_last_frame: false,
					disable_nsfw: false,
					...(framed && { image_with_roles: images }),
				});
			}
		expect(row.save).toMatchObject({ seconds: 45, basis: "provider" });
		expect(row.d4).toEqual({ d4: "declared" });
		expect(row.accountRegion).toBe(true);
		expect(row.recovery).toBe("uncorrelated");
		expect(row).not.toHaveProperty("containerNote");
		expect(row.submitObjects).toEqual(["generation.task"]);
		expect(row.recorded.map(({ wire }) => wire)).toEqual([
			"video_operation",
			"aspect_ratio",
			"dynamic_range",
			"generate_audio",
			...(framed ? [] : ["image_with_roles"]),
			...(row.references ? [] : ["reference_images"]),
			"video_with_roles",
			"video_list",
			...(row.references ? [] : ["audio_with_roles"]),
			"metadata",
			"metadata.media",
			"client_business_id",
			"callback_url",
			"trace_id",
		]);
	});
}

for (const row of happyWanCandidates.filter((row) => row.references)) {
	test(`${row.key.model} refuses altered reference bodies after draft validation`, () => {
		const draft = {
			...createDerivedVideoDraft(row, "", undefined, [first, last]),
			referenceAudio: "http://audio.example.com/take.mp3",
		};
		const body = buildToapisDerivedVideoBody(row, draft);
		for (const change of [
			{ model: "another" },
			{ reference_task_type: "auto" },
			{ reference_images: [last, first] },
			{ image_with_roles: [] },
			{ audio_with_roles: undefined },
			{ audio_with_roles: [{ url: draft.referenceAudio, role: "reference_image" }] },
			{ disable_nsfw: true },
			{ client_business_id: "unexpected" },
			{ prompt: "" },
			{ metadata: {} },
		])
			expect(happyWanReferenceBodyProblem(row, { ...body, ...change }, draft)).toBeTrue();
	});
}
