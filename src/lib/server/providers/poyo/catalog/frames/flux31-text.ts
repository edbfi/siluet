import type { QueueKey } from "../../../../../shared/media-catalog/queue-row";
import type { FrameBound } from "./evidence";

export const flux31TextModels: readonly string[] = [
	"flux-3.1/text-to-video",
	"flux-3.1-fast/text-to-video",
];

export const isFlux31Text = (key: QueueKey) =>
	key.provider === "poyo" &&
	key.route === "POST /api/generate/submit" &&
	key.operation === "text-to-video" &&
	flux31TextModels.includes(key.model);

// Black Forest Labs, Sizing (228–248). Poyo.ai's 720p 16:9 matches hd.
export const flux31Grid = [
	["16:9", 1280, 704, 1920, 1088],
	["9:16", 704, 1280, 1088, 1920],
	["1:1", 960, 960, 1440, 1440],
	["21:9", 1440, 608, 2176, 928],
	["2:1", 1344, 672, 2016, 1024],
	["4:3", 1088, 800, 1632, 1216],
	["3:4", 800, 1088, 1216, 1632],
	["9:21", 608, 1440, 928, 2176],
] as const;

export const flux31Overview = {
	url: "https://docs.bfl.ml/flux_3_1/flux31_video_overview.md",
	sha256: "4c58de26936ed52b12c1b637845e45eb9289e8c03312d1c60d351b6c3fed2c8d",
	accessedAt: "2026-12-23",
	quote: [
		"Both modes support every workflow, resolution, and reference type",
		...flux31Grid.map(([ratio, w, h]) => `| \`${ratio}\` | ${w} × ${h} |`),
	].join("\n"),
};

export const flux31Api = {
	url: "https://docs.bfl.ml/api-reference/utility/generate-a-video-with-flux-3-1.md",
	sha256: "326dc8b7ea735cd26833d230944b91fe6581ee926abecab970925711913e3b1a",
	accessedAt: "2026-12-23",
	quote: "Output aspect ratio. `auto` lets the harness choose from the prompt and any inputs.",
};

// The API (198–205, 227–265) offers both modes the same eight ratios or Auto.
// Siluet infers a prompt-only choice within hd. Neither source guarantees it.
// The widest and tallest frames set the edge limit, the square sets the area.
export const flux31TextBounds: readonly FrameBound[] = flux31TextModels.map((model) => ({
	model,
	operations: ["text-to-video"],
	tier: "720p",
	ratios: ["auto"],
	edge: Math.max(...flux31Grid.flatMap(([, w, h]) => [w, h])),
	area: Math.max(...flux31Grid.map(([, w, h]) => w * h)),
	sources: [flux31Overview, flux31Api],
}));

export const flux31Input = "25823526c774ba001d46e0c7590d9f37d9e745f0a19473b4418a3d3e96a20afe";
// Poyo.ai's manual (22–38, 58–84) and model page (64–75), read 2026-12-23.
// Both text IDs share the input and the model's choice of frame proportions.
export const flux31Manual = {
	url: "https://docs.poyo.ai/api-manual/video-series/flux-3-1.md",
	sha256: "6883359812f9bceb4b1783087e448fea14eaa119046121b87c25de5961c2c866",
};
export const flux31Guides = [
	flux31Manual,
	{
		url: "https://poyo.ai/models/flux-3-1/llms.txt",
		sha256: "b357f520c3779979f46f0a008488133ca61e5eb3fa68bd3b1e99b25ad5ebe7c7",
	},
	flux31Overview,
	flux31Api,
];
