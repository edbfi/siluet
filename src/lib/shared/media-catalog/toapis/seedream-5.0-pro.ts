import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Seedream 5.0 Pro page, typed in full (G10a). Each quote is its line on the page. */
export const seedream50ProPage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/seedream-5.0-pro/generation",
	accessed: "2026-12-09",
	markdownSha256: "23663c392970a3a054edd9d98577769d44241fd1dc13aee142955956bf53fb0b",
	models: ["doubao-seedream-5-0-pro", "doubao-seedream-5-0-pro-global"],
	status: {
		names: [
			{
				line: 181,
				quote: 'curl "https://api.toapis.com/v1/images/generations/TASK_ID" \\',
			},
		],
		links: [],
	},
	edit: {
		max: 10,
		countQuote: {
			line: 115,
			quote:
				"- Image count: 0-10 for ordinary generation/editing (omit for text-to-image); exactly 1 when `layer_decomposition=true`",
		},
		file: { maxBytes: 30000000, minSide: 15, maxPixels: 36000000, maxAspect: 16 },
		fileQuote: { line: 120, quote: "- Total pixels: not exceeding 6000×6000 px" },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 88,
		quote:
			"Number of images to generate. Seedream 5.0 Pro supports `1` or omitted only (sequential multi-image generation is not supported).",
	},
	d4: {
		state: "declared",
		accountRegion: true,
		quote: {
			line: 53,
			quote:
				"- `false`: Allow NSFW content generation (subject to account and regional eligibility)",
		},
	},
	count: 1,
	verdicts: {
		"sequential-image-set": {
			state: "unsupported",
			reason:
				"provider-unsupported: ToAPIs says sequential multi-image generation is not supported",
			line: 174,
			quote:
				"Sequential multi-image generation (`sequential_image_generation`, `sequential_image_generation_options`), streaming (`stream=true`), and web search (`tools`) are not supported.",
			observedOn: "2026-12-04",
		},
	},
	saveBound: {
		mode: "pixels",
		maxPixels: 4624220,
		quote: {
			line: 82,
			quote:
				'Ordinary generation/editing also accepts `1K`, `2K`, or explicit `WIDTHxHEIGHT` pixels (total pixels `921600-4624220`, aspect ratio `[1/16, 16]`). `3K`, `4K`, and `size="auto"` are not supported.',
		},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 61,
				quote:
					"Recommended length: up to 300 Chinese characters or 600 English words for best results",
			},
			gap: {
				state: "unknown",
				reason: "prompt limit not documented",
				question: 10,
			},
		},
		{
			wire: "metadata.resolution",
			kind: "enum",
			quote: {
				line: 134,
				quote:
					'Image resolution (`1K` or `2K`). **Explicitly pass `"1K"` or `"2K"` in every request** so billing tier and output resolution stay aligned.',
			},
			values: ["1K", "2K"],
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 82,
				quote:
					'Ordinary generation/editing also accepts `1K`, `2K`, or explicit `WIDTHxHEIGHT` pixels (total pixels `921600-4624220`, aspect ratio `[1/16, 16]`). `3K`, `4K`, and `size="auto"` are not supported.',
			},
			values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9", "9:21", "1K", "2K"],
			default: "1:1",
			preselect: "1:1",
			custom: {
				gap: {
					state: "unknown",
					reason: "which metadata.resolution a pixel size aligns with is undocumented",
					question: 11,
				},
			},
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 88,
				quote:
					"Number of images to generate. Seedream 5.0 Pro supports `1` or omitted only (sequential multi-image generation is not supported).",
			},
			min: 1,
			max: 1,
			default: 1,
		},
		{
			wire: "metadata.output_format",
			kind: "enum",
			quote: {
				line: 146,
				quote: "Output image file format. Accepts `png` (default) or `jpeg`.",
			},
			values: ["png", "jpeg"],
			default: "png",
		},
		{
			wire: "metadata.optimize_prompt_options",
			kind: "enum",
			quote: { line: 155, quote: "- `mode` (string): Optimization mode, supports `standard`" },
			values: ["standard"],
			optional: true,
		},
		{
			wire: "metadata.watermark",
			kind: "boolean",
			quote: {
				line: 167,
				quote: "Whether to add a visible watermark to the generated image",
			},
			default: false,
		},
	],
	combinations: [
		{
			when: {
				size: "1K",
			},
			refuses: {
				"metadata.resolution": ["2K"],
			},
			quote: {
				line: 134,
				quote:
					'Image resolution (`1K` or `2K`). **Explicitly pass `"1K"` or `"2K"` in every request** so billing tier and output resolution stay aligned.',
			},
		},
		{
			when: {
				size: "2K",
			},
			refuses: {
				"metadata.resolution": ["1K"],
			},
			quote: {
				line: 134,
				quote:
					'Image resolution (`1K` or `2K`). **Explicitly pass `"1K"` or `"2K"` in every request** so billing tier and output resolution stay aligned.',
			},
		},
		{
			when: {
				"metadata.resolution": "1K",
			},
			refuses: {
				size: ["2K"],
			},
			quote: {
				line: 134,
				quote:
					'Image resolution (`1K` or `2K`). **Explicitly pass `"1K"` or `"2K"` in every request** so billing tier and output resolution stay aligned.',
			},
		},
		{
			when: {
				"metadata.resolution": "2K",
			},
			refuses: {
				size: ["1K"],
			},
			quote: {
				line: 134,
				quote:
					'Image resolution (`1K` or `2K`). **Explicitly pass `"1K"` or `"2K"` in every request** so billing tier and output resolution stay aligned.',
			},
		},
	],
	recorded: [],
};
