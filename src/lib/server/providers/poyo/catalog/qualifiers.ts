import { referenceOperations } from "../../../../shared/video-studio/poyo-references";
import {
	nanoBanana2,
	nanoBanana2New,
	newFourteen,
	officialOnly,
	officialResolution,
	officialSizes,
	proAuto,
	proFourteen,
	proOnly,
} from "./overrides";
import { flux3, hailuo02, kling30, veoOfficial } from "./video/schemas";

/**
 * How a model-scoped qualifier ("only", "also supports") in a schema several models share is
 * resolved: by exclusions on the named models, as true of every model on the hash, or by the
 * later slice that owns the operation it qualifies, which resolves it there.
 */
export type QualifierDisposition = {
	readonly schemaSha256: string;
	/** The description's path in the schema, such as `properties/size`. */
	readonly path: string;
	/** The qualifier's words, a substring of the description. */
	readonly quote: string;
	readonly applies:
		| { readonly to: "narrowed"; readonly models: readonly string[] }
		/** A reference maximum that applies only to the named models, each with its bound note. */
		| { readonly to: "documented-max"; readonly models: readonly string[] }
		| { readonly to: "every-model"; readonly reason: string }
		| { readonly to: "slice"; readonly slice: string; readonly reason: string }
		/**
		 * A cross-field rule states the clause: one rule per source on the same hash, binding every
		 * operation this disposition scopes and exactly these models. The reason says why the clause
		 * does not apply to the other models on the hash.
		 */
		| {
				readonly to: "ruled";
				readonly rules: { readonly catalog?: string; readonly rest?: string };
				readonly models: readonly string[];
				readonly reason: string;
		  };
	/** The operations the disposition covers; without it, every operation of each sharing model. */
	readonly operations?: readonly string[];
};

const scoped = (
	operations: readonly string[],
	disposition: QualifierDisposition,
): QualifierDisposition => ({ ...disposition, operations });
const frameModes = ["first-frame-to-video", "first-and-last-frame-to-video"];

const narrowed = (
	schemaSha256: string,
	path: string,
	quote: string,
	models: readonly string[],
): QualifierDisposition => ({ schemaSha256, path, quote, applies: { to: "narrowed", models } });
const every = (
	schemaSha256: string,
	path: string,
	quote: string,
	reason: string,
): QualifierDisposition => ({ schemaSha256, path, quote, applies: { to: "every-model", reason } });
const documentedMax = (
	schemaSha256: string,
	quote: string,
	models: readonly string[],
): QualifierDisposition => ({
	schemaSha256,
	path: "properties/image_urls",
	quote,
	applies: { to: "documented-max", models },
});
const later = (
	schemaSha256: string,
	path: string,
	quote: string,
	slice: string,
	reason: string,
): QualifierDisposition => ({ schemaSha256, path, quote, applies: { to: "slice", slice, reason } });

const klingO3Auto = "`auto` is only supported when `model` is `kling-o3-image-edit`";
const wan26 = "41083bcfaca4aca4ee5f3bf539ba70708ffadecc236288458f26dead7166add8";
const kling16 = "6778c00251972c2504f27559295ad61e7905dd10da1b18a2a0bd3e1ad98a2804";
const happyWanCatalog = "e64abb04c3ea5ba6e706d582e430cd71da8c061d09f3dbd4c4bdf1ca7534e326";
const happyWanRest = "d75122ba159732eb8f5a10da427106f996ae5c801d1b513697eb427d70cbb958";
const ltxRest = "449bdbec5f6264e5085737562ad521e53d04a1f78d8304e532aff1a61aa91150";

export const qualifierDispositions: readonly QualifierDisposition[] = [
	// Images (G4 and G5 narrow their own rows; closed-schema rows wait for G6).
	...["enable_web_search", "output_format"].map((field) =>
		narrowed(nanoBanana2, `properties/${field}`, proOnly, ["nano-banana-2", "nano-banana-2-edit"]),
	),
	narrowed(nanoBanana2, "properties/size", proAuto, ["nano-banana-2", "nano-banana-2-edit"]),
	// 14 references apply to nano-banana-pro-edit only; nano-banana-2-edit stays undocumented.
	documentedMax(nanoBanana2, proFourteen, ["nano-banana-pro-edit"]),
	// Both edit IDs on the hash take up to 14; text-to-image sends none.
	documentedMax(nanoBanana2New, newFourteen, [
		"nano-banana-2-new-edit",
		"nano-banana-2-official-edit",
	]),
	...["seed", "output_format"].map((field) =>
		narrowed(nanoBanana2New, `properties/${field}`, officialOnly, [
			"nano-banana-2-new",
			"nano-banana-2-new-edit",
		]),
	),
	narrowed(nanoBanana2New, "properties/resolution", officialResolution, [
		"nano-banana-2-new",
		"nano-banana-2-new-edit",
	]),
	narrowed(nanoBanana2New, "properties/size", officialSizes, [
		"nano-banana-2-new",
		"nano-banana-2-new-edit",
	]),
	narrowed(
		"26cc8c186945c63718b5f9920dcb66caf693027fcb69d45c317d0bba5a5ce8b4",
		"properties/size",
		klingO3Auto,
		["kling-o3-image"],
	),
	narrowed(
		"09be1f794c0bc319d6cb20d10c4efeef1a647763989729f138e898819b946343",
		"properties/size",
		klingO3Auto,
		["kling-o3-image"],
	),
	every(
		"c4276e0f15562652e10d52e884b3747a6cbe2634ed013b8865e9d6aef1f9a330",
		"properties/resolution",
		"applies only to",
		"a billing note on the 4K tier, the same for generation and edit",
	),
	every(
		"137c5f6682d15a8181f2f287740779b4ee0017e0edf987efef40fbe9b25f2d6e",
		"properties/output_format",
		"gif is text-to-image only",
		"Flare and Sunburst share it; gif is never offered",
	),
	every(
		"722e20de1fe41ebdd636a8eef58925556a5fb78438388668bf81efca5230e2b7",
		"properties/output_compression",
		"Only allowed when output_format is jpeg or webp",
		"a cross-field rule on Flare and Sunburst alike (G6)",
	),
	every(
		"cd875db0230a102f2a6c5409dc30165973e7225fc4aac8953858113aa3b859c7",
		"properties/image_urls",
		"Only the first image is used",
		"both Kontext edit IDs take exactly one reference, and text-to-image sends none",
	),
	every(
		"43b01090d5928aa2cad963a49e9a17cd4d4f8f9dccce4ceb1caefb1fbb671813",
		"properties/image_urls",
		"Required for seedream-5.0-flash-edit only",
		"the edit ID requires 1–10 references, and text-to-image sends none",
	),
	later(
		"e420a101c689154810200e98c3f55b2498e1af3a5c89fe1fcf4ebb5771038778",
		"properties/mode",
		"Image to vector only",
		"P3 · GIF and SVG output",
		"applies to image-to-vector",
	),
	// Video (G7 and later own these operations).
	// Text-to-video: the 1080p clause names only veo3.1-lite-official, and the image_urls clauses
	// are the frame and reference modes'.
	scoped(["text-to-video"], {
		schemaSha256: veoOfficial,
		path: "properties/duration",
		quote: "supports 8 seconds only",
		applies: {
			to: "ruled",
			rules: {
				catalog: "veo3.1-lite-official-1080p-duration-catalog",
				rest: "veo3.1-lite-official-1080p-duration-rest",
			},
			models: ["veo3.1-lite-official"],
			reason:
				"The 1080p clause names only veo3.1-lite-official, so in text mode it does not apply to veo3.1-fast-official or veo3.1-quality-official, and neither do the two image_urls clauses.",
		},
	}),
	scoped(
		["first-frame-to-video"],
		later(
			veoOfficial,
			"properties/duration",
			"supports 8 seconds only",
			"question 11",
			"No single-image starting role is quoted.",
		),
	),
	scoped(
		["first-and-last-frame-to-video"],
		every(
			veoOfficial,
			"properties/duration",
			"supports 8 seconds only",
			"Only Lite and three-image requests require 8 seconds. Fast and Quality pairs allow 4, 6 or 8 seconds.",
		),
	),
	// G8b: reference mode's three-image clause names `generation_type: "reference"`, which only
	// veo3.1-fast-official and -quality-official take.
	scoped(["reference-to-video"], {
		schemaSha256: veoOfficial,
		path: "properties/duration",
		quote: "supports 8 seconds only",
		applies: {
			to: "ruled",
			rules: {
				catalog: "veo3.1-official-reference-duration-catalog",
				rest: "veo3.1-official-reference-duration-rest",
			},
			models: ["veo3.1-fast-official", "veo3.1-quality-official"],
			reason:
				"The three-image clause names generation_type reference, which veo3.1-lite-official does not support; it has no reference mode.",
		},
	}),
	scoped(
		["text-to-video"],
		every(
			veoOfficial,
			"properties/image_urls",
			"supports duration 8 only",
			"text mode sends no image_urls, so neither count clause applies to it",
		),
	),
	scoped(
		frameModes,
		every(
			veoOfficial,
			"properties/image_urls",
			"supports duration 8 only",
			"The two-image restriction names Lite alone, held for image input.",
		),
	),
	scoped(
		referenceOperations,
		every(
			veoOfficial,
			"properties/image_urls",
			"supports duration 8 only",
			"Three reference images require the fixed eight-second duration on both Official models.",
		),
	),
	scoped(
		["first-frame-to-video"],
		later(
			wan26,
			"properties/image_urls",
			"wan2.6-image-to-video only",
			"question 11",
			"its first-frame key is held with no documented frame size, and its image_urls reads as a reference, not a start frame",
		),
	),
	scoped(
		["text-to-video", "video-edit"],
		every(
			wan26,
			"properties/image_urls",
			"wan2.6-image-to-video only",
			"text and video-edit modes send no image_urls",
		),
	),
	later(
		wan26,
		"properties/video_urls",
		"wan2.6-video-to-video only",
		"P3 · source-video operations on Poyo.ai",
		"applies to video-to-video",
	),
	scoped(
		frameModes,
		later(
			kling16,
			"properties/end_image_url",
			"only supported by kling-1.6/pro",
			"question 3",
			"Kling 1.6's frame keys send cfg_scale, a number, whose class has no representative until a frame size is documented",
		),
	),
	scoped(
		["text-to-video"],
		every(
			kling16,
			"properties/end_image_url",
			"only supported by kling-1.6/pro",
			"text mode sends no end_image_url",
		),
	),
	later(
		"82119d2525581cc169f1f42706c599bd265cd40d8db492f5fcd3315b107473c3",
		"properties/end_image_url",
		"Only supported by kling-2.1/pro",
		"question 11",
		"Kling 2.1's frame keys are held with no documented frame size",
	),
	...(
		[
			[["text-to-video", ...frameModes], null],
			[referenceOperations, "P3 · character and object elements"],
			[["multi-shot-video-generation"], "P3 · multi-shot"],
		] as const
	).map(([operations, slice]) =>
		scoped(
			operations,
			slice
				? later(
						"9964baaeadb18556a7291ad8f3b4340ccbabf2d3eacf85f5d6570faf63c93225",
						"properties/kling_elements",
						"Only allowed in `reference-to-video`",
						slice,
						"applies to reference-to-video",
					)
				: narrowed(
						"9964baaeadb18556a7291ad8f3b4340ccbabf2d3eacf85f5d6570faf63c93225",
						"properties/kling_elements",
						"Only allowed in `reference-to-video`",
						["kling-o3/4K", "kling-o3/pro", "kling-o3/standard"],
					),
		),
	),
	every(
		"9c7e19355c63b53b8ea70530cca46d6069ae7787a2d3b0a832ee1ac345b307a3",
		"properties/image_urls",
		"only 1 image allowed",
		"both Wan Animate models take one image",
	),
	// Each frame ID's count is a rule tied to its role note; the other IDs send no image_urls.
	...(
		[
			["flux-3/image-to-video", "first-frame-to-video"],
			["flux-3/first-last-frame-to-video", "first-and-last-frame-to-video"],
		] as const
	).map(([model, operation]) =>
		scoped([operation], {
			schemaSha256: flux3,
			path: "properties/image_urls",
			quote: "image-to-video and first-last-frame-to-video only",
			applies: {
				to: "ruled",
				rules: { catalog: `${model}-image-urls-catalog`, rest: `${model}-image-urls-rest` },
				models: [model],
				reason:
					"Each Flux 3 frame ID has its own operation, and its count rule binds that ID alone.",
			},
		}),
	),
	scoped(
		["text-to-video", "positioned-keyframes-to-video", "video-extension"],
		every(
			flux3,
			"properties/image_urls",
			"image-to-video and first-last-frame-to-video only",
			"the text, keyframes and extend IDs send no image_urls",
		),
	),
	later(
		flux3,
		"properties/keyframes",
		"flux-3/keyframes-to-video only",
		"P3 · positioned, last-frame and multi keyframes",
		"applies to positioned keyframes",
	),
	later(
		flux3,
		"properties/keyframes/items/properties/frame_index",
		"flux-3/keyframes-to-video only",
		"P3 · positioned, last-frame and multi keyframes",
		"applies to positioned keyframes",
	),
	later(
		flux3,
		"properties/keyframes/items/properties/image_url",
		"flux-3/keyframes-to-video only",
		"P3 · positioned, last-frame and multi keyframes",
		"applies to positioned keyframes",
	),
	later(
		flux3,
		"properties/video_url",
		"flux-3/extend-video only",
		"P3 · video extension",
		"applies to video extension",
	),
	every(
		"c3a887caedac099bbc8bb610f89ddfb0f8172fce381674c8c36b5766dcd19979",
		"properties/image_urls",
		"Only one image is supported",
		"both Kling 3.0 Turbo tiers take one first frame",
	),
	scoped(
		["multi-shot-video-generation"],
		later(
			kling30,
			"properties/image_urls",
			"provide only the start frame URL",
			"P3 · multi-shot",
			"the clause qualifies multi-shot mode",
		),
	),
	scoped(
		["text-to-video", ...frameModes],
		every(
			kling30,
			"properties/image_urls",
			"provide only the start frame URL",
			"text mode sends no image_urls, and the frame modes are single-shot, whose frames the role notes quote",
		),
	),
	...["reference_audio_urls", "reference_image_urls", "reference_video_urls"].map((field) =>
		every(
			"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
			`properties/${field}`,
			"Supports up to",
			"a reference limit both Seedance 2 IDs share",
		),
	),
	narrowed(
		"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
		"properties/resolution",
		"`seedance-2-fast` supports `480p` and `720p` only",
		["seedance-2-fast"],
	),
	narrowed(hailuo02, "properties/duration", "(hailuo-02 only)", ["hailuo-02-pro"]),
	scoped(
		frameModes,
		later(
			hailuo02,
			"properties/end_image_url",
			"(image-to-video only)",
			"question 11",
			"Hailuo 02's frame keys are held with no documented frame size",
		),
	),
	scoped(
		["text-to-video"],
		every(
			hailuo02,
			"properties/end_image_url",
			"(image-to-video only)",
			"text mode sends no end_image_url",
		),
	),
	scoped(
		["text-to-video"],
		narrowed(hailuo02, "properties/resolution", "(hailuo-02 image-to-video only)", [
			"hailuo-02",
			"hailuo-02-pro",
		]),
	),
	scoped(
		["first-frame-to-video"],
		narrowed(hailuo02, "properties/resolution", "(hailuo-02 image-to-video only)", [
			"hailuo-02-pro",
		]),
	),
	// First and last frames send end_image_url, which the 512P clause excludes; Hailuo 02 Pro's
	// resolution exclusion still stands there.
	scoped(
		["first-and-last-frame-to-video"],
		later(
			hailuo02,
			"properties/resolution",
			"512P is only available without end_image_url",
			"question 11",
			"Hailuo 02's frame keys are held with no documented frame size",
		),
	),
	// HappyWan and HappyWan Prime share both schemas (31c3c39, OpenAPI 2026-12-09). Each "only"
	// names a mode's media or a video-only file, never one of the two IDs.
	...[happyWanCatalog, happyWanRest].flatMap((digest) => [
		every(
			digest,
			"properties/generate_audio",
			"video-only",
			"a video-only file is what `false` returns, the same for both IDs",
		),
		every(
			digest,
			"properties/reference_task_type",
			"`reference_video_urls` only",
			"extension takes source clips as its only media, the same for both IDs",
		),
	]),
	// LTX 2.5 Fast and Pro share the OpenAPI input added on 2026-12-09. Both clauses scope the
	// audio-to-video mode, the same for both IDs.
	every(
		ltxRest,
		"properties/audio_url",
		"Only `prompt`, `image_urls`, and `aspect_ratio` can be sent with it",
		"the fields audio-to-video accepts, the same for both IDs",
	),
	every(
		ltxRest,
		"properties/prompt",
		"required only when `image_urls` is not provided",
		"when audio-to-video needs a prompt, the same for both IDs",
	),
];
