import { isSeedance2FrameAuto } from "../../../../../shared/video-studio/seedance2-auto";
import { kling30Following, klingO3Following } from "../video/kling30-pair";
import { pixverseV7 } from "../video/schemas";
import type { InputFollowing } from "./evidence";
import { seedance2FrameAuto } from "./seedance2-frames";
import { alibabaWan3, byteplusPage, poyoDocsPage, ratioPage, wan3Models } from "./sources";

const wan3Adaptive = "the model automatically matches the aspect ratio of the first frame";
const wan3OutputVideo = alibabaWan3(
	"guide",
	"Output video Resolution : 480P, 720P, 1080P (default). Aspect ratio : 16:9, 4:3, 1:1, 3:4, 9:16, adaptive (default, adapts to the input media).",
);
const wan3FrameModes = alibabaWan3(
	"guide",
	[
		wan3Models,
		`First frame to video Set type to first_frame It is recommended to set ratio to adaptive ; ${wan3Adaptive}`,
		`First and last frames to video Set type to first_frame and last_frame It is recommended to set ratio to adaptive ; ${wan3Adaptive}`,
	].join("\n"),
);

const seedance25Follows =
	"For first-frame and first-and-last-frame image-to-video, the model automatically preserves the aspect ratio of the first-frame image specified by";

const both = ["first-frame-to-video", "first-and-last-frame-to-video"];
const first = ["first-frame-to-video"];

/** Frame operations quoted as following their starting frame, each with its source. */
export const inputFollowing: readonly InputFollowing[] = [
	kling30Following,
	klingO3Following,
	{
		model: "h3-max",
		operations: both,
		source: ratioPage(
			"h3-max",
			"eeb89cf4bd940e772cd1f6286d34d9028eb5f79f88e47ccd905d2b3d4193b646",
			"Image mode follows the starting image; do not pass `aspect_ratio`.",
		),
	},
	// The input-following frame rows without a ratio.
	{
		model: "h3-max-turbo",
		operations: both,
		source: ratioPage(
			"h3-max-turbo",
			"725226b2f29c0e567028c4ddf3d5c60500d98cc5650938bfa29fd5c87e6775df",
			"Image-guided generation follows the first image's aspect ratio.",
		),
	},
	{
		model: "pixverse-v7",
		operations: first,
		source: {
			kind: "schema",
			source: "catalog",
			field: "aspect_ratio",
			sha256: pixverseV7,
			quote: "Image-to-video derives output proportions from the starting frame in image_urls.",
		},
	},
	{
		model: "pixverse-v6-max",
		operations: first,
		source: ratioPage(
			"pixverse-v6-max",
			"63f98400bf898f2e2bdf3a2d176895736f32ef8786260cc55be32c7c4c1c76bb",
			"The output follows the image, so do not send `aspect_ratio`.",
		),
	},
	{
		model: "kling-4.0-flash",
		operations: first,
		source: {
			kind: "schema",
			source: "rest",
			field: "aspect_ratio",
			sha256: "342ad3332db12a8c5c7ad0404480f17e1919dd3d7ea9529b7dcee33a47708397",
			quote: "those modes follow the aspect ratio of the starting frame",
		},
	},
	{
		model: "seedance-2.5-flash",
		operations: both,
		source: {
			kind: "schema",
			source: "catalog",
			field: "aspect_ratio",
			sha256: "d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86",
			quote:
				"Use auto when image_urls is provided; the output then follows the aspect ratio of the first frame.",
		},
		auto: "Use auto when image_urls is provided; the output then follows the aspect ratio of the first frame.",
	},
	// Input-following rows whose ratio no quote or frame-mode example ties to image mode. `auto` is offered
	// only where it is quoted as following the image, or on Seedance 2 under its own decision.
	...(
		[
			[
				"flux-3-max/image-to-video",
				both,
				"64722df30e44256420636bed523ffbc3a08afe3d5ee76dc36128ec35b811e1ff",
				"Output aspect ratio.",
				"follows the first image for image or keyframe input",
			],
			[
				"flux-3/image-to-video",
				first,
				"aed6ace1167e8e0ca5b9b7d6ef919d925c7bc992e64dc8bbccbe963dde13a95c",
				"Output aspect ratio (all Flux 3 models).",
			],
			[
				"flux-3/first-last-frame-to-video",
				["first-and-last-frame-to-video"],
				"aed6ace1167e8e0ca5b9b7d6ef919d925c7bc992e64dc8bbccbe963dde13a95c",
				"Output aspect ratio (all Flux 3 models).",
			],
			...(
				[
					["ltx-2.5-fast", "d8a0f9f840792c62ea25dafd0e34d1ca930519b5aafed8df479d8e6de751a7b5"],
					["ltx-2.5-pro", "d2971b4708dbf60f5dae1c8805c5b8f6794f1bfaad2b44499fea6168b35b7fe2"],
				] as const
			).map(([model, sha256]) => [
				model,
				both,
				sha256,
				"Output aspect ratio.",
				"auto (follow the input image) for image-to-video",
			]),
			[
				"seedance-2-mini",
				both,
				"7613c4abce786c08d7b404df7609ca797ef0ec84c1c9a8acd9db9cadbb7ed390",
				"Optional output video aspect ratio.",
			],
			[
				"wan2.7-image-to-video",
				both,
				"46fae0dfb47db7ac30c168e6619786b4ff3e1361cbb9ae00d9c038c631741919",
			],
			// Seedance 2's one frame-mode example sends a ratio with two frames (T7); its first frame
			// and seedance-2-fast have none.
			[
				"seedance-2",
				first,
				"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
				"Optional output video aspect ratio.",
			],
			[
				"seedance-2-fast",
				both,
				"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
				"Optional output video aspect ratio.",
			],
		] as [string, readonly string[], string, string?, string?][]
	).map(
		([model, operations, sha256, quote, auto]): InputFollowing => ({
			model,
			operations,
			source: {
				kind: "ratio",
				source: "catalog",
				field: "aspect_ratio",
				sha256,
				...(quote && { quote }),
			},
			...(auto && { auto }),
			...(operations.every((operation) =>
				isSeedance2FrameAuto({ provider: "poyo", model, operation }),
			) && seedance2FrameAuto(model)),
		}),
	),
	// Wan 3.0's `adaptive` follows the first frame on Alibaba Cloud's words for each frame mode.
	...["wan3.0-image-to-video", "wan3.0-prime-image-to-video"].map(
		(model): InputFollowing => ({
			model,
			operations: both,
			source: {
				kind: "ratio",
				source: "catalog",
				field: "aspect_ratio",
				sha256: "7842eed6cc1b7324c459565479bfd9860935754a610580aaf99563e1663ee23b",
			},
			auto: wan3Adaptive,
			autoSources: [wan3FrameModes, wan3OutputVideo],
			autoValue: "adaptive",
			autoTiers: ["480p", "720p", "1080p"],
		}),
	),
	// Seedance 2.5's frame mode sends `auto`, its only frame-mode value on Poyo.ai's page. BytePlus
	// allows only `adaptive` in those modes for the 2.5 series and says the model keeps the first
	// frame's aspect ratio there; its 1080p and 4k are codec-held whatever the frame. Runway agrees
	// that keyframes set the shape (api.md, `seedance2_5`, 937). Poyo.ai and BytePlus supply
	// the evidence for `auto`.
	{
		model: "seedance-2.5",
		operations: both,
		source: {
			kind: "ratio",
			source: "catalog",
			field: "aspect_ratio",
			sha256: "a111be3789d0bad2c0c918fc59ff626db35f64e5aae6af68c670cbe5f8c3c921",
		},
		auto: seedance25Follows,
		autoSources: [
			byteplusPage(
				"create-video-generation-task-api",
				[
					"For video editing and extension, the model selects the video to edit or extend based on the prompt intent, then automatically preserves the aspect ratio of the selected video.",
					seedance25Follows,
					"* **Seedance\\\\-2.5**: Default `720p`; Options `480p`, `720p`, `1080p`, `4k`",
				].join("\n"),
			),
			poyoDocsPage(
				"seedance-2.5",
				"33f507ca19837b8d6ab9606b973e19a7bcf6e594a0859f66169b63e92f063946",
				"`image_urls` accepts up to two images. Frame mode and reference mode are separate input modes, and frame mode uses `aspect_ratio: auto`.",
			),
		],
		autoValue: "auto",
		autoTiers: ["480p", "720p"],
	},
];

/** The input-following record of one frame operation, if its source quotes one. */
export const followingRecord = (
	model: string,
	operation: string,
	records: readonly InputFollowing[] = inputFollowing,
) => records.find((entry) => entry.model === model && entry.operations.includes(operation));
