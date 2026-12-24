import {
	happyWanInputs,
	poyoHappyWanModels,
} from "../../../../../shared/media-catalog/poyo-happywan";
import { vertexVeo31 } from "../../example-containers";
import { happyWanMaker } from "../video/happywan";
import { runwayRatio } from "../video/runway";
import { magi2, pixverseV7, veoImageModels, veoPairPage } from "../video/schemas";
import type { ExplicitRatio, FrameEvidence } from "./evidence";
import { alibabaWan3, byteplusPage, ratioPage, runway, wan3Models } from "./sources";

const wan3ReferenceMode =
	"Parameter settings : ratio is recommended to be set to adaptive (adaptive to the reference assets), and duration to 2~30 s or -1.";

const seedanceRatios = byteplusPage(
	"video-generation-tutorial",
	[
		"Specifies the output video aspect ratio. Supported values: 16:9, 4:3, 1:1, 3:4, 9:16, 21:9, and adaptive.",
		"Specifies the output video resolution. Supported values vary by model.",
	].join("\n"),
);
/**
 * The tutorial now defers tier support to each edition. Quote the matching API row
 * alongside the table permitting a specified ratio for omni reference-to-video.
 */
function seedanceReferenceRatio(tiers: string) {
	const cell =
		"Supports specifying an available aspect ratio or allowing the model to select one based on the prompt\\u003Cbr\\u003E\\u003Cbr\\u003E\\u003E Supports `adaptive` or a specified aspect ratio |";
	return byteplusPage(
		"create-video-generation-task-api",
		[
			tiers,
			"|Task type | |Dreamina\\\\-Seedance\\\\-2.6 series and Dreamina\\\\-Seedance\\\\-2.5 series |Dreamina\\\\-Seedance\\\\-2.0 series |",
			"|Omni reference\\\\-to\\\\-video |Video editing \\u002F video extension |",
			`||Reference\\\\-to\\\\-video |${cell}${cell}`,
		].join("\n"),
	);
}
/** Runway's keyframe shape rule applies only with a position. Seedance references omit it. */
const runwaySeedanceReference =
	"- `promptImage` (string or array of object, required) - An image or array of images. Use position `first`/`last` for keyframe mode, or omit position for reference images. The two modes cannot be mixed.";

const modelPage = (slug: string, sha256: string, quote: string): FrameEvidence => ({
	kind: "page",
	url: `https://poyo.ai/models/${slug}/llms.txt`,
	accessedAt: "2026-12-05",
	sha256,
	quote,
});
const first = ["first-frame-to-video"];
const last = ["first-and-last-frame-to-video"];
const reference = ["reference-to-video"];
const geminiRatio =
	"The aspect ratio of the generated video. 16:9 is landscape, and 9:16 is portrait.";

/**
 * Frame operations whose chosen ratio sets the output, each with its per-key evidence (G8's explicit-ratio rows): the
 * page's frame-mode example, which sends non-empty `image_urls` with `aspect_ratio`, or the
 * OpenAPI input's field description, recorded in page-reviews.json under `ratios`.
 */
export const explicitRatios: readonly ExplicitRatio[] = [
	{
		model: "pixverse-v7",
		operations: reference,
		rule: "prose",
		source: {
			kind: "schema",
			source: "catalog",
			field: "aspect_ratio",
			sha256: pixverseV7,
			quote: "Reference-to-video accepts auto (default) and all eight fixed ratios.",
		},
	},
	{
		model: "muse-video-2",
		operations: first,
		rule: "prose",
		source: {
			kind: "schema",
			source: "rest",
			field: "aspect_ratio",
			sha256: "9d9e52c0357b22d6c588dc16c2757f2532fa5b64162cd69c02c0fbbf51e0d1a4",
			quote:
				"With `image_urls`, `reference_video_urls`, or `video_url`, leave unset to follow the closest supported ratio of the input media, or specify one of the six ratios explicitly.",
		},
	},
	{
		model: "muse-video-2",
		operations: reference,
		rule: "prose",
		source: {
			kind: "schema",
			source: "rest",
			field: "aspect_ratio",
			sha256: "9d9e52c0357b22d6c588dc16c2757f2532fa5b64162cd69c02c0fbbf51e0d1a4",
			quote: "Defaults to `16:9` for text-to-video and reference-to-video.",
		},
	},
	// Alibaba's task rule explicitly covers reference mode, independently of Poyo.ai's examples.
	...poyoHappyWanModels.map(
		(model): ExplicitRatio => ({
			model,
			operations: reference,
			rule: "prose",
			source: {
				kind: "vendor",
				maker: "Alibaba Cloud",
				quote: "A reference-to-video task. No special restrictions apply to ratio or duration .",
				tiers: ["480p", "720p", "1080p"],
				ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
				sources: [
					{
						url: happyWanMaker.api,
						accessedAt: "2026-12-18",
						quote:
							"A reference-to-video task. No special restrictions apply to ratio or duration .\n21:9 16:9 4:3 1:1 3:4 9:16",
					},
					{
						url: happyWanMaker.guide,
						accessedAt: "2026-12-18",
						quote:
							"reference_task_type=reference ; resolution is 480P / 720P / 1080P (default) or 4K ( happywan-prime only); ratio is adaptive (default) or a specified aspect ratio",
					},
				],
			},
		}),
	),
	// Poyo.ai's output-ratio wording and Alibaba's mode rules (Docs first, 8 December).
	...poyoHappyWanModels.map(
		(model): ExplicitRatio => ({
			model,
			operations: ["first-frame-to-video", "first-and-last-frame-to-video"],
			rule: "prose",
			source: {
				kind: "schema",
				source: "catalog",
				field: "aspect_ratio",
				sha256: happyWanInputs.catalog,
				quote: "Output aspect ratio.",
			},
		}),
	),

	...veoImageModels.map(
		(model): ExplicitRatio => ({
			model,
			operations: last,
			rule: "prose",
			source: {
				kind: "vendor",
				quote: "aspect ratio of the generated videos",
				tiers: ["720p", "1080p"],
				ratios: ["16:9", "9:16"],
				sources: [
					{
						url: veoPairPage,
						accessedAt: "2026-12-14",
						quote: "aspect ratio of the generated videos\n720p\n1080p\n16:9\n9:16",
					},
				],
			},
		}),
	),
	{
		model: "veo3.1-quality-official",
		// quality-reference names Quality, generation_type reference, three links and 9:16.
		exampleSha256: "4fd855d5157185d5c168026d3fe025e603dc25e307fe857649412b4ab83a00f7",
		operations: reference,
		rule: "example",
		source: {
			kind: "page",
			url: "https://docs.poyo.ai/api-manual/video-series/veo-3-1-official.md",
			accessedAt: "2026-12-14",
			sha256: "22016a650e0cec0ba093b9b38718b236880506c507f6e679abe7da9a50cce1e2",
			quote: "quality-reference:",
		},
	},
	{
		model: "veo3.1-fast-official",
		operations: reference,
		rule: "prose",
		source: {
			kind: "vendor",
			maker: "Google",
			quote: "Use reference images Asset images Supported",
			tiers: ["720p", "1080p"],
			ratios: ["16:9", "9:16"],
			sources: [
				{
					url: vertexVeo31.url,
					accessedAt: "2026-12-14",
					quote:
						"Use reference images Asset images Supported\nSupported aspect ratios: 9:16, 16:9\nSupported output resolutions: 720p, 1080p",
				},
			],
		},
	},
	{
		model: "flux-3.1/image-to-video",
		operations: first,
		rule: "example",
		source: modelPage(
			"flux-3-1",
			"b357f520c3779979f46f0a008488133ca61e5eb3fa68bd3b1e99b25ad5ebe7c7",
			"Image to video:",
		),
	},
	{
		model: "gemini-omni-1.1-flash",
		operations: last,
		rule: "example",
		source: modelPage(
			"gemini-omni-1-1-flash",
			"91b7de5954e73afc562d8cb4f4eefa9b3129898919ae3b7cd83ac0520fa49a1e",
			"First and last frame video:",
		),
	},
	{
		model: "gemini-omni-1.1-flash",
		operations: first,
		rule: "prose",
		source: {
			kind: "schema",
			source: "rest",
			field: "aspect_ratio",
			sha256: "cfd55ec1a364f53c50f254007b598c8fd42752bd69263ac7ebb0230d936aa171",
			quote: geminiRatio,
		},
	},
	{
		model: "gemini-omni-1.2-flash",
		operations: last,
		rule: "example",
		source: modelPage(
			"gemini-omni-1-2-flash",
			"4e9f73223c69c794341625fb4af1d14bc5f8740091dc01b9bc93978066182cae",
			"First and last frame video:",
		),
	},
	{
		model: "gemini-omni-1.2-flash",
		operations: first,
		rule: "prose",
		source: {
			kind: "schema",
			source: "rest",
			field: "aspect_ratio",
			sha256: "2ba54285b21efbfc23ce5128584e03f227851d7888c4f795440307e7f7d567ba",
			quote: geminiRatio,
		},
	},
	// Poyo.ai's paired example sends a ratio (also in the Seedance 2 manual, 130–144).
	// BytePlus permits a fixed ratio for 2.0 and crops a mismatched last frame to the first
	// (create-video-generation-task-api.md, 540–543 and 271). Runway instead uses the ratio
	// only for the tier with keyframes (api.md, 817). Poyo.ai leaves precedence unclear.
	{
		model: "seedance-2",
		operations: last,
		rule: "example",
		source: modelPage(
			"seedance-2",
			"446ca4d0510edf6fa4ac6bbe3e79de3ba9324394197194e50102e53667be17b3",
			"Seedance 2 First and Last Frame:",
		),
	},
	// G8b: reference modes whose own source ties the ratio to reference mode. Each queueing group
	// registers its records as it queues; Vidu Q4's stays held by its example, which names no file.
	{
		model: "h3-max",
		operations: reference,
		rule: "prose",
		source: ratioPage(
			"h3-max",
			"eeb89cf4bd940e772cd1f6286d34d9028eb5f79f88e47ccd905d2b3d4193b646",
			"Reference mode supports the same ratios plus `adaptive`, which is its default.",
		),
	},
	// The declared and open-absent reference rows: prose that names reference mode, or the model's
	// own reference example with a ratio.
	...(
		[
			[
				"grok-imagine-video-1.5",
				"2ce8f7e1cae03236586697aab234a4bf2a7d3af28a71afe4d07a9f4a8a1b0748",
				"Only for text and reference modes.",
			],
			[
				"happy-horse",
				"b6d466e548eaafbec500c17b2738bb26ed913feec0afc91282fa03d3afc65c00",
				"Output aspect ratio for text-to-video and reference-to-video",
			],
			[
				"happy-horse-1.1",
				"997dc360e2a13661ec4cfd9810b28465e96ab91cf2d60104f5782256009151f1",
				"Output aspect ratio for text-to-video and reference-to-video",
			],
			[
				"magi-2",
				magi2,
				"Text-to-video and reference-to-video use `16:9` (default), `9:16`, `1:1`, `4:3`, `3:4` or `21:9`.",
			],
		] as const
	).map(
		([model, sha256, quote]): ExplicitRatio => ({
			model,
			operations: reference,
			rule: "prose",
			source: { kind: "schema", source: "catalog", field: "aspect_ratio", sha256, quote },
		}),
	),
	{
		// Its example also sends reference video and audio, which G8b never sends.
		model: "seedance-2-fast",
		operations: reference,
		rule: "example",
		source: {
			kind: "page",
			url: "https://docs.poyo.ai/api-manual/video-series/seedance-2.md",
			accessedAt: "2026-12-03",
			sha256: "58e89ce6154b85d7b7b161cc950ff0c5c4cbc08c75b46859f1499072686890f7",
			quote: "seedance-2-fast-multimodal-reference:",
		},
	},
	{
		model: "wan2.7-reference-to-video",
		operations: reference,
		rule: "example",
		source: modelPage(
			"wan-2-7-video",
			"4d93888eb64c32f6bbcb83eb83fe87623739fb1c9ae0b8cf1773b6e7df20a968",
			"Reference to video:",
		),
	},
	runwayRatio,
	// The closed-absent reference rows, which queue after the D4 acknowledgement.
	{
		model: "flux-3.1/reference-to-video",
		operations: reference,
		rule: "example",
		source: {
			kind: "page",
			url: "https://docs.poyo.ai/api-manual/video-series/flux-3-1.md",
			accessedAt: "2026-12-13",
			sha256: "6883359812f9bceb4b1783087e448fea14eaa119046121b87c25de5961c2c866",
			quote: "summary: Reference to video",
		},
	},
	...(
		[
			[
				"gemini-omni-1.1-flash",
				"gemini-omni-1-1-flash",
				"91b7de5954e73afc562d8cb4f4eefa9b3129898919ae3b7cd83ac0520fa49a1e",
			],
			[
				"gemini-omni-1.2-flash",
				"gemini-omni-1-2-flash",
				"4e9f73223c69c794341625fb4af1d14bc5f8740091dc01b9bc93978066182cae",
			],
		] as const
	).map(
		([model, slug, sha256]): ExplicitRatio => ({
			model,
			operations: reference,
			rule: "example",
			source: modelPage(slug, sha256, "Reference image video:"),
		}),
	),
	{
		model: "kling-4.0",
		operations: reference,
		rule: "prose",
		source: {
			kind: "schema",
			source: "catalog",
			field: "aspect_ratio",
			sha256: "cc88ed1db96333ec4fe3061f3a4298184dd67bc6c6dc5f4866f23e8d78bbc276",
			quote: "Output aspect ratio for text or reference generation only.",
		},
	},
	{
		model: "kling-4.0-flash",
		operations: reference,
		rule: "prose",
		source: {
			kind: "schema",
			source: "catalog",
			field: "aspect_ratio",
			sha256: "166d00d3f049e709803836134ac8ff379d845061f88dab5a85c17dd53927f39a",
			quote: "Output aspect ratio for text or reference generation only.",
		},
	},
	{
		// Its example also sends reference audio, which G8b never sends.
		model: "seedance-2.5-flash",
		operations: reference,
		rule: "example",
		source: ratioPage(
			"seedance-2-5-flash",
			"ab1294a7fba9877b01f3c3448595c92778abd820679c1e04fc8c3cf1ac469c3d",
			"### Reference to Video",
		),
	},
	// Poyo.ai states no reference-mode frame for Wan 3.0. Alibaba Cloud's ratio sets "the generated
	// video" in every mode of its one All-in-One model, its output section lists Poyo.ai's five
	// ratios beside `adaptive`, and reference mode only recommends `adaptive`, which stays held.
	...["wan3.0-reference-to-video", "wan3.0-prime-reference-to-video"].map(
		(model): ExplicitRatio => ({
			model,
			operations: reference,
			rule: "prose",
			source: {
				kind: "vendor",
				quote: wan3ReferenceMode,
				tiers: ["480p", "720p", "1080p"],
				ratios: ["16:9", "4:3", "1:1", "3:4", "9:16"],
				sources: [
					alibabaWan3(
						"api-reference",
						[
							"Wan3.0 is an All-in-One reference-based video generation model that supports Text-to-Video , Image-to-Video (first frame/first-last frame), and Reference-based Video Generation .",
							"resolution string (Optional) Resolution tier of the generated video. Default value: 1080P . Valid values: 1080P 720P 480P ratio string (Optional) Aspect ratio of the generated video.",
						].join("\n"),
					),
					alibabaWan3(
						"guide",
						[
							wan3Models,
							wan3ReferenceMode,
							"Output video Resolution : 480P, 720P, 1080P (default). Aspect ratio : 16:9, 4:3, 1:1, 3:4, 9:16, adaptive (default, adapts to the input media).",
						].join("\n"),
					),
				],
			},
		}),
	),
	// Poyo.ai ties no Seedance 2.0, 2.0 Mini or 2.5 reference ratio to reference mode. Runway, which
	// hosts all three, takes their reference images on the endpoint whose `ratio` sets "the resolution
	// of the output video", and BytePlus names the ratios. A tier or ratio neither states stays held,
	// and so does `auto`; Seedance 2's 1080p cells read the stated frames above. Their 480p and 720p
	// cells read their labels, which differ from the sizes Runway and BytePlus list (853 × 480 against
	// 2.0's 864 × 496 at 480p 16:9, 1680 × 720 against 1470 × 630 at 720p 21:9); every listed size
	// fits D6, so D6's check of the file, not the label, decides Save, and Review promises no label
	// size there.
	...(
		[
			[
				"seedance-2",
				["480p", "720p", "1080p"],
				"#### POST /v1/image_to_video - model `seedance2`",
				"- `ratio` (string) - one of `992:432`, `864:496`, `752:560`, `640:640`, `560:752`, `496:864`, `1470:630`, `1280:720`, `1112:834`, `960:960`, `834:1112`, `720:1280`, `2206:946`, `1920:1080`, `1664:1248`, `1440:1440`, `1248:1664`, `1080:1920`, `3840:1646`, `3840:2160`, `3840:2880`, `3840:3840`, `2880:3840`, `2160:3840`. The resolution of the output video. With a first or last frame in `promptImage`, the video keeps the frame's shape and `ratio` only sets the resolution tier, so the delivered size follows the frame.",
				"* **Seedance\\\\-2.0**: Default `720p`; Options `480p`, `720p`, `1080p`, `4k`",
			],
			[
				"seedance-2-mini",
				["480p", "720p"],
				"#### POST /v1/image_to_video - model `seedance2_mini`",
				"- `ratio` (string) - one of `992:432`, `864:496`, `752:560`, `640:640`, `560:752`, `496:864`, `1470:630`, `1280:720`, `1112:834`, `960:960`, `834:1112`, `720:1280`. The resolution of the output video. Seedance 2.0 Mini supports 480p and 720p only. With a first or last frame in `promptImage`, the video keeps the frame's shape and `ratio` only sets the resolution tier, so the delivered size follows the frame.",
				"* **Seedance\\\\-2.0\\\\-mini**: Default `720p`; Options `480p`, `720p`",
			],
			[
				"seedance-2.5",
				["480p", "720p"],
				"#### POST /v1/image_to_video - model `seedance2_5`",
				"- `ratio` (string) - one of `992:432`, `854:480`, `752:560`, `640:640`, `560:752`, `480:854`, `1470:630`, `1280:720`, `1112:834`, `960:960`, `834:1112`, `720:1280`, `2206:946`, `1920:1080`, `1664:1248`, `1440:1440`, `1248:1664`, `1080:1920`, `4398:1886`, `3840:2160`, `3326:2494`, `2880:2880`, `2494:3326`, `2160:3840`, `3840:1646`, `3840:2880`, `3840:3840`, `2880:3840`. The resolution of the output video. Seedance 2.5 supports 480p, 720p, 1080p, and 4K. With a first or last frame in `promptImage`, the video keeps the frame's shape and `ratio` only sets the resolution tier, so the delivered size follows the frame.",
				"* **Seedance\\\\-2.5**: Default `720p`; Options `480p`, `720p`, `1080p`, `4k`",
			],
		] as const
	).map(
		([model, tiers, heading, ratio, resolution]): ExplicitRatio => ({
			model,
			operations: reference,
			rule: "prose",
			source: {
				kind: "vendor",
				quote: runwaySeedanceReference,
				tiers,
				ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
				host: "Runway",
				maker: "BytePlus",
				sources: [
					runway([heading, runwaySeedanceReference, ratio].join("\n")),
					seedanceRatios,
					seedanceReferenceRatio(resolution),
				],
			},
		}),
	),
	// Kling O3's own field ties its ratio to reference mode, and Poyo.ai's native 4K holds every cell
	// (D). Pro and Standard lack reference-only sizes. Runway's image endpoint requires a
	// starting image, and its text sizes do not cover references.
	{
		model: "kling-o3/4K",
		operations: ["reference-to-video"],
		rule: "prose",
		source: {
			kind: "schema",
			source: "catalog",
			field: "aspect_ratio",
			sha256: "9964baaeadb18556a7291ad8f3b4340ccbabf2d3eacf85f5d6570faf63c93225",
			quote: "Supported in `text-to-video` and `reference-to-video`.",
		},
	},
	{
		model: "vidu-q4",
		operations: reference,
		rule: "prose",
		source: {
			kind: "schema",
			source: "catalog",
			field: "aspect_ratio",
			sha256: "52bfed0e7e12fa41091d186fe0f2243aea373c36bc958437a154d099458eefb4",
			quote: "Output aspect ratio for reference-to-video.",
		},
	},
];
