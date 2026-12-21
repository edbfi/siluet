import type { ReviewedFieldExclusion, ReviewedOverride } from "../overrides";
import {
	ff,
	flf,
	frames,
	hailuo02,
	happyHorse,
	happyHorse11,
	kling4Schemas,
	kling30,
	kling45Schemas,
	klingFlash,
	klingGeneration,
	klingO3,
	magi2,
	museVideo2,
	pixverse,
	pixverseV7,
	r2v,
	seedance2,
	veo,
	veoImageModels,
	veoOfficial,
	veoOfficialModels,
	wan27,
} from "./schemas";

const exclusion = (
	model: string,
	field: string,
	schemaSha256: string,
	quote: string,
	quoteAt?: string | null,
	operation = "text-to-video",
): ReviewedFieldExclusion => ({
	model,
	operation,
	field,
	schemaSha256,
	quote,
	...(quoteAt !== undefined && { quoteAt }),
});
const kling304k = "a50b59b2c7d464410d00be018c298ba92633582664c23e524d0e4a1b2e209d17";

const kling45 = kling45Schemas.catalog;
const upgrade = "Pass draft_task_id by itself to upgrade that exact draft directly to 1080p";

/** Fields excluded by operation, with the words that limit them to other modes. */
export const videoExclusions: readonly ReviewedFieldExclusion[] = [
	...["text-to-video", ...frames].map((operation) =>
		exclusion("kling-4.5-preview", "draft_task_id", kling45, upgrade, undefined, operation),
	),
	...["prompt", "image_urls", "aspect_ratio", "duration", "resolution"].map((field) =>
		exclusion(
			"kling-4.5-preview",
			field,
			kling45,
			upgrade,
			"draft_task_id",
			"draft-to-final-video",
		),
	),
	exclusion(
		"kling-4.5-preview",
		"image_urls",
		kling45,
		"Optional keyframe images for image-to-video",
	),
	// Muse uses separate source inputs for editing and continuation.
	...[r2v, "video-extension"].map((operation) =>
		exclusion(
			"muse-video-2",
			"reference_video_urls",
			museVideo2,
			"Video-to-video editing input",
			undefined,
			operation,
		),
	),
	...[r2v, "video-to-video"].map((operation) =>
		exclusion(
			"muse-video-2",
			"video_url",
			museVideo2,
			"Video continuation input",
			undefined,
			operation,
		),
	),
	...[r2v, "video-extension", "video-to-video"].map((operation) =>
		exclusion(
			"muse-video-2",
			"image_urls",
			museVideo2,
			"Use exclusively for single-frame image-to-video mode.",
			undefined,
			operation,
		),
	),
	exclusion("veo3.1-lite", "generation_type", veo, "Frame-to-video (two images)"),
	...veoOfficialModels.map((model) =>
		exclusion(model, "generation_type", veoOfficial, "for image-guided generation"),
	),
	exclusion("happy-horse", "audio_setting", happyHorse.catalog, "Video-edit audio handling"),
	exclusion("wan2.7-text-to-video", "audio_setting", wan27, "for edit-video"),
	exclusion("wan2.7-text-to-video", "multi_shots", wan27, "for image, reference, and edit models"),
	...["kling-o3/4K", "kling-o3/pro", "kling-o3/standard"].map((model) =>
		exclusion(model, "kling_elements", klingO3, "Only allowed in `reference-to-video`"),
	),
	exclusion(
		"kling-4.0-flash",
		"kling_elements",
		"166d00d3f049e709803836134ac8ff379d845061f88dab5a85c17dd53927f39a",
		"Supported in reference generation and editing.",
	),
	exclusion("kling-3.0/4K", "kling_elements", kling304k, "When provided, `image_urls` is required"),
	exclusion(
		"kling-3.0/4K",
		"kling_elements",
		kling304k,
		"Required when `kling_elements` is provided",
		"image_urls",
	),
	...["kling-3.0/pro", "kling-3.0/standard"].flatMap((model) => [
		exclusion(model, "kling_elements", kling30, "When provided, `image_urls` is required"),
		exclusion(
			model,
			"kling_elements",
			kling30,
			"**Required** when `kling_elements` is provided",
			"image_urls",
		),
	]),
	...klingGeneration
		.filter((mode) => mode !== r2v)
		.map((operation) =>
			exclusion(
				"kling-4.0",
				"kling_elements",
				kling4Schemas.catalog,
				"non-empty references or subjects",
				null,
				operation,
			),
		),
	...["hailuo-02", "hailuo-02-pro"].map((model) =>
		exclusion(model, "resolution", hailuo02, "(hailuo-02 image-to-video only)"),
	),
	...["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"].map((operation) =>
		exclusion("hailuo-02-pro", "duration", hailuo02, "(hailuo-02 only)", undefined, operation),
	),
	...frameExclusions(),
];

/** G8: fields the frame modes do not take, each with the words that limit it to other modes. */
function frameExclusions(): ReviewedFieldExclusion[] {
	const on = (
		model: string,
		field: string,
		schemaSha256: string,
		quote: string,
		operations: readonly string[] = frames,
	) =>
		operations.map((operation) =>
			exclusion(model, field, schemaSha256, quote, undefined, operation),
		);
	return [
		...on(
			"kling-4.5-preview",
			"aspect_ratio",
			kling45,
			"Output aspect ratio for text-to-video mode only.",
		),
		...on(
			"pixverse-v7",
			"aspect_ratio",
			pixverseV7,
			"Image-to-video derives output proportions from the starting frame in image_urls.",
			[ff],
		),
		...on(
			"kling-4.0",
			"aspect_ratio",
			kling4Schemas.catalog,
			"Unsupported for first/last-frame generation and editing.",
		),
		...on(
			"hailuo-03",
			"aspect_ratio",
			"3c1c62df8728e05689c50c207c8109bbd8584b13c36478bd3197d512294a66a9",
			"Image-to-video follows the first image.",
		),
		...["kling-o3/4K", "kling-o3/pro", "kling-o3/standard"].flatMap((model) => [
			...on(model, "aspect_ratio", klingO3, "This field is ignored in `image-to-video`"),
			...on(model, "kling_elements", klingO3, "Only allowed in `reference-to-video`"),
		]),
		...on(
			"kling-2.6",
			"aspect_ratio",
			"82339f41b24cd31d5fe9bbe886f32ef3cc54c10e64ee27fc30038cef6bcf8208",
			"(text-to-video only)",
		),
		...["kling-3.0/pro", "kling-3.0/standard"].flatMap((model) =>
			on(
				model,
				"aspect_ratio",
				kling30,
				"when the input contains the first frame image, the aspect_ratio parameter will be ignored",
			),
		),
		...on(
			"h3-max",
			"aspect_ratio",
			"a6ed2d836a9301a26981500d1632c33c902732776f8e24cb692f09c61f02b3d4",
			"Not accepted with image_urls.",
		),
		...on(
			"h3-max-turbo",
			"aspect_ratio",
			"40832515dde164fe9d0aaedc8023bf2e39d49ed89157bb4dfef55799ac7998f4",
			"Omit when image_urls contains images.",
		),
		...on(
			"vidu-q4",
			"aspect_ratio",
			"52bfed0e7e12fa41091d186fe0f2243aea373c36bc958437a154d099458eefb4",
			"Do not send this field for image-to-video.",
			[ff],
		),
		...on(
			"vidu-q4",
			"generate_audio",
			"52bfed0e7e12fa41091d186fe0f2243aea373c36bc958437a154d099458eefb4",
			"Do not send this field for image-to-video.",
			[ff],
		),
		...on(
			"happy-horse",
			"aspect_ratio",
			happyHorse.catalog,
			"Output aspect ratio for text-to-video and reference-to-video",
			[ff],
		),
		...on("happy-horse", "audio_setting", happyHorse.catalog, "Video-edit audio handling", [ff]),
		...on(
			"happy-horse-1.1",
			"aspect_ratio",
			happyHorse11,
			"Output aspect ratio for text-to-video and reference-to-video",
			[ff],
		),
		...on(
			"grok-imagine",
			"aspect_ratio",
			"7d69007ef4854eaebe8336f02dcc30451bbf25e243d9b93a8f19a3d6104cf8d1",
			"(text-to-video only)",
			[ff],
		),
		...on(
			"grok-imagine-video-1.5",
			"aspect_ratio",
			"2ce8f7e1cae03236586697aab234a4bf2a7d3af28a71afe4d07a9f4a8a1b0748",
			"Only for text and reference modes.",
			[ff],
		),
		...["kling-3.0-turbo/pro", "kling-3.0-turbo/standard"].flatMap((model) =>
			on(
				model,
				"aspect_ratio",
				"c3a887caedac099bbc8bb610f89ddfb0f8172fce381674c8c36b5766dcd19979",
				"Not supported when image_urls is provided.",
				[ff],
			),
		),
		...on(
			"kling-1.6/standard",
			"aspect_ratio",
			"6778c00251972c2504f27559295ad61e7905dd10da1b18a2a0bd3e1ad98a2804",
			"Standard image-to-video does not support aspect_ratio.",
			[ff],
		),
		...on(
			"pixverse-v6-max",
			"aspect_ratio",
			pixverse.catalog,
			"Text-to-video only. Image-to-video follows the image.",
			[ff],
		),
		...on(
			"kling-4.0-flash",
			"aspect_ratio",
			klingFlash.catalog,
			"Unsupported for image-to-video and editing.",
			[ff],
		),
		...on(
			"kling-4.0-flash",
			"kling_elements",
			klingFlash.catalog,
			"Supported in reference generation and editing.",
			[ff],
		),
		...on("hailuo-02-pro", "resolution", hailuo02, "(hailuo-02 image-to-video only)"),
		...on(
			"wan2.7-image-to-video",
			"audio_setting",
			wan27,
			"Optional audio setting for edit-video.",
		),
		// G8b: reference mode does not take the video-edit audio handling.
		...on("happy-horse", "audio_setting", happyHorse.catalog, "Video-edit audio handling", [r2v]),
		...on("wan2.7-reference-to-video", "audio_setting", wan27, "for edit-video", [r2v]),
	];
}

/** A docs page that records an override's quote, at the SHA-256 it was read at. */
export type OverridePage = { readonly url: string; readonly sha256: string };

/** Values text-to-video does not take, each with the provider's words. */
export const videoOverrides: readonly ReviewedOverride[] = [
	{
		model: "pixverse-v7",
		operation: "text-to-video",
		field: "aspect_ratio",
		schemaSha256: pixverseV7,
		excludes: ["auto"],
		quote: "Text-to-video accepts the eight fixed ratios",
	},
	// The page's 8 seconds binds every mode a model offers; veo3.1-lite offers text-to-video alone.
	{
		model: "veo3.1-lite",
		operation: "text-to-video",
		field: "duration",
		schemaSha256: veo,
		excludes: [4, 6],
		quote: "VEO 3.1 models on this page use 8 seconds.",
	},
	...veoOfficialModels.flatMap((model) =>
		(veoImageModels.includes(model) ? ["text-to-video", r2v] : ["text-to-video"]).map(
			(operation) => ({
				model,
				operation,
				field: "aspect_ratio",
				schemaSha256: veoOfficial,
				excludes: ["auto"],
				quote: "`auto` is supported for image-to-video and first/last-frame generation.",
			}),
		),
	),
	// MAGI-2's schema reserves `auto` for image_urls mode; text and reference modes name six ratios.
	...["text-to-video", r2v].map((operation) => ({
		model: "magi-2",
		operation,
		field: "aspect_ratio",
		schemaSha256: magi2,
		excludes: ["auto"],
		quote:
			"With `image_urls`, the video follows the aspect ratio of the first frame; leave this field empty or send `auto`.",
	})),
	// G8: the frame modes send `auto`, which the schema or page names for them.
	...frames.map((operation) => ({
		model: "seedance-2.6",
		operation,
		field: "aspect_ratio",
		schemaSha256: "22153b2be7371dda45b41262e422554d9c37698bd66122b6c40679713132e603",
		excludes: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
		quote: "When image_urls is provided, use auto to match the starting frame aspect ratio.",
	})),
	...frames.map((operation) => ({
		model: "seedance-2.6-flash",
		operation,
		field: "aspect_ratio",
		schemaSha256: "cbe2870c1b9d5d26a0d8af90ee66ff1db824754c6b27d10e2c8c3be0e6d7d15d",
		excludes: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
		quote: "When image_urls is provided, use auto to match the starting frame aspect ratio.",
	})),
	...frames.map((operation) => ({
		model: "seedance-2.5-flash",
		operation,
		field: "aspect_ratio",
		schemaSha256: "d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86",
		excludes: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
		quote: "Use auto when image_urls is provided",
	})),
	...frames.map((operation) => ({
		model: "seedance-2.5",
		operation,
		field: "aspect_ratio",
		schemaSha256: "a111be3789d0bad2c0c918fc59ff626db35f64e5aae6af68c670cbe5f8c3c921",
		excludes: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
		quote: "frame mode uses `aspect_ratio: auto`",
		page: {
			url: "https://docs.poyo.ai/api-manual/video-series/seedance-2.5.md",
			sha256: "33f507ca19837b8d6ab9606b973e19a7bcf6e594a0859f66169b63e92f063946",
		},
	})),
	...veoImageModels.map((model) => ({
		model,
		operation: flf,
		field: "generation_type",
		schemaSha256: veoOfficial,
		excludes: ["reference"],
		quote: "`frame`: requires exactly 2 `image_urls`",
	})),
	// The words stand on the docs page, not in the catalog's description.
	...["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"].map(
		(operation) => ({
			model: "veo3.1-lite-official",
			operation,
			field: "resolution",
			schemaSha256: veoOfficial,
			excludes: ["4k"],
			quote: "`veo3.1-lite-official` does not support `4k`",
			page: {
				url: "https://docs.poyo.ai/api-manual/video-series/veo-3-1-official.md",
				sha256: "22016a650e0cec0ba093b9b38718b236880506c507f6e679abe7da9a50cce1e2",
			},
		}),
	),
	...[
		"text-to-video",
		"first-frame-to-video",
		"first-and-last-frame-to-video",
		"reference-to-video",
	].map((operation) => ({
		model: "seedance-2-fast",
		operation,
		field: "resolution",
		schemaSha256: seedance2,
		excludes: ["1080p", "4k"],
		quote: "`seedance-2-fast` supports `480p` and `720p` only.",
	})),
	// G8b: reference mode's own values. Grok's reference mode takes 480p and 720p; each Veo
	// reference key sends `generation_type: "reference"`, the three-image mode.
	{
		model: "grok-imagine-video-1.5",
		operation: r2v,
		field: "resolution",
		schemaSha256: "2ce8f7e1cae03236586697aab234a4bf2a7d3af28a71afe4d07a9f4a8a1b0748",
		excludes: ["1080p"],
		quote: "Reference-to-video supports only 480p and 720p.",
	},
	...veoImageModels.map((model) => ({
		model,
		operation: r2v,
		field: "generation_type",
		schemaSha256: veoOfficial,
		excludes: ["frame"],
		quote: "`reference`: requires exactly 3 `image_urls`",
	})),
	{
		model: "kling-3.0/standard",
		operation: flf,
		field: "multi_shots",
		schemaSha256: kling30,
		excludes: [true],
		quote: "When false, use prompt string.",
	},
	...frames.map((operation) => ({
		model: "kling-o3/standard",
		operation,
		field: "multi_shots",
		schemaSha256: klingO3,
		excludes: [true],
		quote: "When true, use `multi_prompt` instead of `prompt`.",
	})),
	// Text-to-video sends the prompt; multi-shot is its own operation.
	...(
		[
			["kling-3.0/pro", kling30, "When false, use prompt string."],
			["kling-3.0/standard", kling30, "When false, use prompt string."],
			["kling-3.0/4K", kling304k, "When true, use `multi_prompt` instead of `prompt`."],
			["kling-o3/4K", klingO3, "When true, use `multi_prompt` instead of `prompt`."],
			["kling-o3/pro", klingO3, "When true, use `multi_prompt` instead of `prompt`."],
			["kling-o3/standard", klingO3, "When true, use `multi_prompt` instead of `prompt`."],
		] as const
	).map(([model, schemaSha256, quote]) => ({
		model,
		operation: "text-to-video",
		field: "multi_shots",
		schemaSha256,
		excludes: [true],
		quote,
	})),
];
