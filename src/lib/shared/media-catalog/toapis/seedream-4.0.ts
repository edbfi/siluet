import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Seedream 4.0 page, typed in full (G10a). Each quote is its line on the page. */
export const seedream40Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/seedream-4.0/generation",
	accessed: "2026-12-09",
	markdownSha256: "e18a8e5845aa591b771cb769be911419fc43961f31f71e7aeca0e31a6f302dbe",
	models: ["doubao-seedream-4-0"],
	status: {
		names: [
			{
				line: 206,
				quote: 'curl "https://api.toapis.com/v1/images/generations/TASK_ID" \\',
			},
		],
		links: [],
	},
	edit: {
		max: 14,
		countQuote: {
			line: 108,
			quote: "- Maximum 14 images (combined reference images + generated images must be ≤ 15)",
		},
		file: { maxBytes: 30000000, minSide: 15, maxPixels: 36000000, maxAspect: 16 },
		fileQuote: { line: 113, quote: "- Total pixels: not exceeding 6000×6000 px" },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 166,
		quote: "- `disabled`: Disable sequential mode, generates only 1 image (default)",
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
			line: 78,
			quote:
				'Also accepts resolution keywords (`1K`, `2K`, `4K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `921600-16777216`, i.e. `1280x720` to `4096x4096`, aspect ratio `[1/16, 16]`). `size="auto"` is not supported.',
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
				line: 129,
				quote: "Image resolution",
			},
			values: ["1K", "2K", "4K"],
			default: "2K",
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 78,
				quote:
					'Also accepts resolution keywords (`1K`, `2K`, `4K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `921600-16777216`, i.e. `1280x720` to `4096x4096`, aspect ratio `[1/16, 16]`). `size="auto"` is not supported.',
			},
			values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9", "9:21", "1K", "2K", "4K"],
			default: "1:1",
			preselect: "1:1",
			custom: {
				range: {
					minPixels: 921600,
					maxPixels: 16777216,
					maxAspect: 16,
				},
				pending: "class not yet qualified: custom size",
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
				line: 117,
				quote:
					"Optional random seed (`-1` to `2147483647`) for best-effort reproducibility of generated content. Exact determinism is not guaranteed.",
			},
			min: -1,
			max: 2147483647,
			optional: true,
		},
		{
			wire: "metadata.optimize_prompt_options",
			kind: "construct",
			quote: {
				line: 146,
				quote: "Prompt optimization options",
			},
			gap: {
				state: "pending",
				reason: "uses nested object",
			},
		},
		{
			wire: "metadata.watermark",
			kind: "boolean",
			quote: {
				line: 196,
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
				size: "1K",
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
					'Also accepts resolution keywords (`1K`, `2K`, `4K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `921600-16777216`, i.e. `1280x720` to `4096x4096`, aspect ratio `[1/16, 16]`). `size="auto"` is not supported.',
			},
		},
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
					'Also accepts resolution keywords (`1K`, `2K`, `4K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `921600-16777216`, i.e. `1280x720` to `4096x4096`, aspect ratio `[1/16, 16]`). `size="auto"` is not supported.',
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
					'Also accepts resolution keywords (`1K`, `2K`, `4K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `921600-16777216`, i.e. `1280x720` to `4096x4096`, aspect ratio `[1/16, 16]`). `size="auto"` is not supported.',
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
					'Also accepts resolution keywords (`1K`, `2K`, `4K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `921600-16777216`, i.e. `1280x720` to `4096x4096`, aspect ratio `[1/16, 16]`). `size="auto"` is not supported.',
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
				"- To generate multiple images in one request, you must also set `metadata.sequential_image_generation: \"auto\"` and `metadata.sequential_image_generation_options: {\"max_images\": <count>}`. Passing `n > 1` alone does not automatically enable sequential mode",
		},
		auto: { line: 167, quote: "- `auto`: Enable sequential mode, can generate multiple images" },
		maxImages: {
			line: 184,
			quote:
				"- `max_images` (integer): Specify the maximum number of images to generate, Range: 1-15 (combined with reference images must be ≤ 15)",
		},
		totalQuote: { line: 175, quote: "- Total reference images + generated images must be ≤ 15" },
	},
};
