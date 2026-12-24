import type { FrameBound } from "./evidence";

// Black Forest Labs, Resolution (128–151). Include 9:21 in the inferred
// Auto range even though Poyo.ai offers only the first seven fixed ratios.
const hd = [
	["21:9", 1440, 608],
	["2:1", 1344, 672],
	["16:9", 1280, 704],
	["4:3", 1088, 800],
	["1:1", 960, 960],
	["3:4", 800, 1088],
	["9:16", 704, 1280],
	["9:21", 608, 1440],
] as const;

export const flux3Overview = {
	url: "https://docs.bfl.ml/flux_3/flux3_video.md",
	sha256: "c44a17c4bc5a9f4eb0b668565d0d29ded6b424dfaf99b5f41e8f59ea1f0b17fc",
	accessedAt: "2026-12-24",
	quote: hd.map(([ratio, w, h]) => `| ${ratio} | ${w} × ${h} |`).join("\n"),
};

export const flux3Api = {
	url: "https://docs.bfl.ml/api-reference/utility/generate-a-video-with-flux-3.md",
	sha256: "0cbf6fc7e5d3cb735eff9938d89254382d9b2620d9620a14db24242bcdad14c1",
	accessedAt: "2026-12-24",
	quote: "Output aspect ratio. `auto` lets the harness choose from the prompt and any references.",
};

// Flux3VideoT2VInputs (173–231) allows Auto and all eight ratios. Siluet
// infers that 720p maps to hd and the prompt selects within this grid.
// The longest edge and largest area come from different frames.
export const flux3TextBounds: readonly FrameBound[] = [
	{
		model: "flux-3/text-to-video",
		operations: ["text-to-video"],
		tier: "720p",
		ratios: ["auto"],
		edge: Math.max(...hd.flatMap(([, w, h]) => [w, h])),
		area: Math.max(...hd.map(([, w, h]) => w * h)),
		sources: [flux3Overview, flux3Api],
	},
];

// Poyo.ai manual (312–337) and model page (20–21, 43–68), read 2026-12-24.
// The manual and BFL overview include the search metadata recorded in
// video-markdown-publications.ts alongside the older G14c pins.
export const flux3TextSpec = "ac3e7eba02756a363fbb319348e96234e0208270781f2f87749f89d60b408f91";
export const flux3TextSources = {
	input: "aed6ace1167e8e0ca5b9b7d6ef919d925c7bc992e64dc8bbccbe963dde13a95c",
	guides: [
		{
			url: "https://docs.poyo.ai/api-manual/video-series/flux-3.md",
			sha256: "e72d9c18501f409e5505e8253e7902d5d964afb5f2a99e6d98088d34e0c7bab7",
		},
		{
			url: "https://poyo.ai/models/flux-3/llms.txt",
			sha256: "a0c699dcfa7b344ddf9ec4ff9951ae3805c4e65b9b3c56351bb42ade7addd3b9",
		},
		flux3Overview,
		flux3Api,
	],
};
