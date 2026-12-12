import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Seedream 4.5 page, typed in full (G10a). Each quote is its line on the page. */
export const seedream45Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/seedream-4.5/generation",
	accessed: "2026-12-09",
	markdownSha256: "4ed5f0ff1f68fa39e0138a390a15475d85e358c3ebfab17893bc17c794c4c671",
	models: ["doubao-seedream-4-5"],
	status: {
		names: [
			{
				line: 203,
				quote: 'curl "https://api.toapis.com/v1/images/generations/TASK_ID" \\',
			},
		],
		links: [],
	},
	edit: {
		max: 14,
		countQuote: {
			line: 107,
			quote: "- Maximum 14 images (combined reference images + generated images must be ≤ 15)",
		},
		file: { maxBytes: 30000000, minSide: 15, maxPixels: 36000000, maxAspect: 16 },
		fileQuote: { line: 112, quote: "- Total pixels: not exceeding 6000×6000 px" },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 163,
		quote:
			"- `disabled`: Disable sequential mode, generates only 1 image even with multiple reference images (default)",
	},
	d4: {
		state: "declared",
		accountRegion: true,
		quote: {
			line: 51,
			quote:
				"- `false`: Allow NSFW content generation (subject to account and regional eligibility)",
		},
	},
	count: 1,
	saveBound: {
		mode: "pixels",
		maxPixels: 16777216,
		quote: {
			line: 134,
			quote:
				"> **Note:** Seedream 4.5 does not support `1K` resolution; total pixel range is `3686400-16777216` (`2560x1440` to `4096x4096`)",
		},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 59,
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
				line: 128,
				quote: "Image resolution",
			},
			values: ["2K", "4K"],
			default: "2K",
			documented: {
				values: ["4K"],
				maxPixels: 16777216,
			},
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 78,
				quote:
					'Also accepts resolution keywords (`2K`, `4K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `3686400-16777216`, i.e. `2560x1440` to `4096x4096`, aspect ratio `[1/16, 16]`). `1K` and `size="auto"` are not supported.',
			},
			values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9", "9:21", "2K", "4K"],
			default: "1:1",
			preselect: "1:1",
			custom: {
				range: {
					minPixels: 3686400,
					maxPixels: 16777216,
					maxAspect: 16,
				},
				pending: "class not yet qualified: custom size",
			},
			documented: {
				values: ["4K"],
				maxPixels: 16777216,
			},
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 86,
				quote: "Range: 1-15 (minimum 1, maximum 15)",
			},
			min: 1,
			max: 15,
			default: 1,
		},
		{
			wire: "seed",
			kind: "integer",
			quote: {
				line: 116,
				quote:
					"Optional random seed (`-1` to `2147483647`) for best-effort reproducibility of generated content. Exact determinism is not guaranteed.",
			},
			min: -1,
			max: 2147483647,
			optional: true,
		},
		{
			wire: "metadata.optimize_prompt_options",
			kind: "enum",
			quote: {
				line: 148,
				quote:
					"- `mode` (string): Optimization mode. Seedream 4.5 supports `standard` only (`fast` is not supported)",
			},
			values: ["standard"],
			optional: true,
		},
		{
			wire: "metadata.watermark",
			kind: "boolean",
			quote: {
				line: 193,
				quote: "Whether to add a visible watermark to the generated image",
			},
			default: false,
		},
	],
	// Siluet uses one resolution control per request. The page lists size keywords without
	// specifying how a second resolution field would interact with them.
	combinations: [
		{
			when: {
				size: "2K",
			},
			refuses: {
				"metadata.resolution": [
					{
						any: true,
					},
				],
			},
			quote: {
				line: 78,
				quote:
					'Also accepts resolution keywords (`2K`, `4K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `3686400-16777216`, i.e. `2560x1440` to `4096x4096`, aspect ratio `[1/16, 16]`). `1K` and `size="auto"` are not supported.',
			},
		},
		{
			when: {
				size: "4K",
			},
			refuses: {
				"metadata.resolution": [
					{
						any: true,
					},
				],
			},
			quote: {
				line: 78,
				quote:
					'Also accepts resolution keywords (`2K`, `4K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `3686400-16777216`, i.e. `2560x1440` to `4096x4096`, aspect ratio `[1/16, 16]`). `1K` and `size="auto"` are not supported.',
			},
		},
		{
			when: {
				size: {
					custom: true,
				},
			},
			refuses: {
				"metadata.resolution": [
					{
						any: true,
					},
				],
			},
			quote: {
				line: 78,
				quote:
					'Also accepts resolution keywords (`2K`, `4K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `3686400-16777216`, i.e. `2560x1440` to `4096x4096`, aspect ratio `[1/16, 16]`). `1K` and `size="auto"` are not supported.',
			},
		},
	],
	recorded: [],
	sequential: {
		max: 15,
		references: 13,
		total: 15,
		countAlone: {
			line: 92,
			quote:
				'- To generate multiple images in one request, you must also set `metadata.sequential_image_generation: "auto"` and `metadata.sequential_image_generation_options: {"max_images": <count>}`. Passing `n > 1` alone does not automatically enable sequential mode',
		},
		auto: { line: 164, quote: "- `auto`: Enable sequential mode, can generate multiple images" },
		maxImages: {
			line: 181,
			quote:
				"- `max_images` (integer): Specify the maximum number of images to generate, Range: 1-15 (combined with reference images must be ≤ 15)",
		},
		totalQuote: { line: 172, quote: "- Total reference images + generated images must be ≤ 15" },
	},
};
