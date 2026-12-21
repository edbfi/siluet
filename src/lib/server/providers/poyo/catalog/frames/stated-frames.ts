import { happyWanDimensions } from "../../../../../shared/media-catalog/happywan";
import {
	happyWanOperations,
	poyoHappyWanModels,
} from "../../../../../shared/media-catalog/poyo-happywan";
import { happyWanMaker } from "../video/happywan";
import { pixverseManual } from "../video/pixverse";
import type { StatedFrame, StatedSource } from "./evidence";
import { standardFrames } from "./seedance26";
import { klingO34K, poyoDocsPage, runway } from "./sources";

const bfl: StatedSource = {
	url: "https://docs.bfl.ml/flux_3/flux3_video.md",
	accessedAt: "2026-11-27",
	quote:
		"`uhd` at 16:9 delivers 3840 × 2176 rather than 3840 × 2160, the same way `fhd` delivers 1920 × 1088.",
};
const byteplus: StatedSource = {
	url: "https://docs.byteplus.com/en/docs/ModelArk/1520757",
	accessedAt: "2026-11-27",
	quote: "Width and height pixel values corresponding to different aspect ratios",
};
const ltx: StatedSource = {
	url: "https://docs.ltx.io/models/ltx-2-5.md",
	accessedAt: "2026-11-27",
	quote: "3840x2160",
};
// Flux 3's frame rows take the text model's stated frames, which classify only an over-cap
// cell as envelope on an input-following operation.
const flux3 = ["flux-3/text-to-video", "flux-3/image-to-video", "flux-3/first-last-frame-to-video"];
const seedance2 = ["seedance-2"];

export const museFrames = [
	["16:9", 1280, 720],
	["9:16", 720, 1280],
	["1:1", 720, 720],
	["4:3", 960, 720],
	["3:4", 720, 960],
	["21:9", 1680, 720],
] as const;

/** Frames a vendor, Poyo.ai or a measured clip states for a tier and ratio. */
export const statedFrames: readonly StatedFrame[] = [
	...standardFrames,
	// The manual gives a pixel size only for 2K widescreen.
	{
		models: ["pixverse-v7"],
		operations: ["text-to-video", "reference-to-video"],
		tier: "2k",
		ratio: "16:9",
		width: 2560,
		height: 1440,
		sources: [{ ...pixverseManual, accessedAt: "2026-12-18", quote: "2560×1440" }],
	},
	// FAQ 04 names these sizes for all workflows. Only the three generation modes
	// below have qualified aspect controls. Queue checks the visible section pin.
	...museFrames.map(
		([ratio, width, height]): StatedFrame => ({
			models: ["muse-video-2"],
			operations: ["text-to-video", "first-frame-to-video", "reference-to-video"],
			tier: "720p",
			ratio,
			width,
			height,
			sources: [
				{
					url: "https://poyo.ai/models/muse-video-2",
					accessedAt: "2026-12-18",
					quote: `${ratio} (${width}×${height})`,
				},
			],
		}),
	),
	// Alibaba API, Video aspect ratios and pixel dimensions. The guide confirms Adaptive.
	...happyWanDimensions.map(
		({ cell, width, height }): StatedFrame => ({
			models: poyoHappyWanModels,
			operations: happyWanOperations,
			tier: cell.resolution,
			ratio: cell.ratio,
			width,
			height,
			sources: [
				{ url: happyWanMaker.api, accessedAt: "2026-12-18", quote: `${width}×${height}` },
				{
					url: happyWanMaker.guide,
					accessedAt: "2026-12-18",
					quote: "ratio is adaptive (default) or a specified aspect ratio",
				},
			],
		}),
	),

	// The Poyo.ai manual matches BFL's hd at 720p 16:9. Use the maker's hd/fhd
	// grid for explicit text, starting-frame and reference ratios, with no Flux 3 Gallery allowances.
	...(
		[
			["16:9", 1280, 704, 1920, 1088],
			["9:16", 704, 1280, 1088, 1920],
			["1:1", 960, 960, 1440, 1440],
			["21:9", 1440, 608, 2176, 928],
			["2:1", 1344, 672, 2016, 1024],
			["4:3", 1088, 800, 1632, 1216],
			["3:4", 800, 1088, 1216, 1632],
			["9:21", 608, 1440, 928, 2176],
		] as const
	).flatMap(([ratio, w, h, fw, fh]) => {
		const models = [
			"flux-3.1/text-to-video",
			"flux-3.1-fast/text-to-video",
			"flux-3.1/image-to-video",
			"flux-3.1/reference-to-video",
		];
		const sources = [
			{
				url: "https://docs.bfl.ml/flux_3_1/flux31_video_overview.md",
				accessedAt: "2026-12-13",
				quote: `| \`${ratio}\` | ${w} × ${h} | ${fw} × ${fh} |`,
				sha256: "4c58de26936ed52b12c1b637845e45eb9289e8c03312d1c60d351b6c3fed2c8d",
			},
		];
		return [
			{
				models,
				tier: "720p",
				ratio,
				width: w,
				height: h,
				sources:
					ratio === "16:9"
						? [
								...sources,
								{
									url: "https://docs.poyo.ai/api-manual/video-series/flux-3-1.md",
									accessedAt: "2026-12-13",
									quote: "For `16:9` output at `720p`, the rendered frame size is `1280×704`.",
									sha256: "6883359812f9bceb4b1783087e448fea14eaa119046121b87c25de5961c2c866",
								},
							]
						: sources,
			},
			{ models, tier: "1080p", ratio, width: fw, height: fh, sources },
		];
	}),
	...(
		[
			["21:9", 2176, 928],
			["2:1", 2016, 1024],
			["16:9", 1920, 1088],
			["4:3", 1632, 1216],
			["1:1", 1440, 1440],
			["3:4", 1216, 1632],
			["9:16", 1088, 1920],
		] as const
	).map(([ratio, width, height]) => ({
		models: flux3,
		tier: "1080p",
		ratio,
		width,
		height,
		sources: [bfl],
	})),
	...(
		[
			["21:9", 2206, 946],
			["16:9", 1920, 1080],
			["4:3", 1664, 1248],
			["1:1", 1440, 1440],
			["3:4", 1248, 1664],
			["9:16", 1080, 1920],
		] as const
	).map(([ratio, width, height]) => ({
		models: seedance2,
		tier: "1080p",
		ratio,
		width,
		height,
		sources: [byteplus],
	})),
	// MAGI-2's docs page states its 1080p frames, and the 21:9 one is over Gallery's limits.
	...(
		[
			["16:9", 1920, 1080],
			["9:16", 1080, 1920],
			["21:9", 2182, 950],
		] as const
	).map(([ratio, width, height]) => ({
		models: ["magi-2"],
		tier: "1080p",
		ratio,
		width,
		height,
		sources: [
			poyoDocsPage(
				"magi-2",
				"fe807ae794df5ca7bc64787e775bdd8119819e358e3ae8a552aa4d99b5747b3c",
				"The frame size follows the aspect ratio, for example 1920×1080 at 16:9, 1080×1920 at 9:16 and 2182×950 at 21:9.",
			),
		],
	})),
	{
		models: ["h3-max"],
		tier: "1080p",
		ratio: "21:9",
		width: 2200,
		height: 942,
		// The rendered page carries a live countdown, so its body's hash does not reproduce.
		sources: [
			{
				url: "https://poyo.ai/models/minimax-h3-max",
				accessedAt: "2026-11-28",
				quote: "The 1080p tier returned a 2200 × 942 widescreen file.",
			},
		],
	},
	{
		models: ["ltx-2.5-fast"],
		tier: "4k",
		ratio: "16:9",
		width: 3840,
		height: 2160,
		sources: [
			ltx,
			{
				clip: "ltx25-fast-4k50.mp4",
				measuredAt: "2026-11-27",
				moovSha256: "d61d1c9f9106a67abe4e032aa053bf891e16d4a0dbe8ea80ceb81c861179bf5e",
			},
		],
	},
	{
		models: ["ltx-2.5-fast"],
		tier: "4k",
		ratio: "9:16",
		width: 2160,
		height: 3840,
		sources: [ltx],
	},
	{
		models: ["ltx-2.5-fast"],
		tier: "1440p",
		ratio: "16:9",
		width: 2560,
		height: 1440,
		sources: [{ ...ltx, quote: "2560x1440" }],
	},
	{
		models: ["ltx-2.5-fast"],
		tier: "1440p",
		ratio: "9:16",
		width: 1440,
		height: 2560,
		sources: [{ ...ltx, quote: "1440x2560" }],
	},
	// Kling O3 4K's stated text sizes are over the caps, so they hold its text cells with the envelope.
	// Runway states them for its text endpoint alone; its reference cells take Poyo.ai's 4K bound.
	...(
		[
			["16:9", 3840, 2160],
			["9:16", 2160, 3840],
			["1:1", 2880, 2880],
		] as const
	).map(([ratio, width, height]) => ({
		models: ["kling-o3/4K"],
		tier: "4k",
		ratio,
		width,
		height,
		operations: ["text-to-video"],
		sources: [
			klingO34K,
			// Runway hosts the same model and states its three 4K text sizes.
			runway(
				"`ratio` (string, required) - one of `3840:2160`, `2160:3840`, `2880:2880`. The resolution of the output video.",
			),
		],
	})),
	{
		models: ["veo3.1-lite"],
		tier: "4k",
		ratio: "16:9",
		width: 3840,
		height: 2160,
		sources: [
			{
				clip: "veo31-lite-4k.mp4",
				measuredAt: "2026-11-27",
				moovSha256: "cc420b4c6936659e9f619fd6eea38986dfe2bc2da2e610dd9e76ee53b409bc1c",
			},
		],
	},
];
