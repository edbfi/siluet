import type { ReviewedRule } from "../schema";
import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Seedream 5.0 page, typed in full (G10a). Each quote is its line on the page. */
export const seedream50Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/seedream-5.0/generation",
	accessed: "2026-12-19",
	markdownSha256: "b723fa0966ed71bb14cab5be0646083c3892bd40a6a80ff18f15d07d9cbf60e5",
	models: ["doubao-seedream-5-0"],
	status: {
		names: [
			{
				line: 223,
				quote: 'curl "https://api.toapis.com/v1/images/generations/TASK_ID" \\',
			},
		],
		links: [],
	},
	edit: {
		max: 14,
		countQuote: {
			line: 109,
			quote: "- Maximum 14 images (combined reference images + generated images must be ≤ 15)",
		},
		file: { maxBytes: 30000000, minSide: 15, maxPixels: 36000000, maxAspect: 16 },
		fileQuote: { line: 114, quote: "- Total pixels: not exceeding 6000×6000 px" },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 183,
		quote:
			"- `disabled`: Disable sequential mode, generates only 1 image even with multiple reference images (default)",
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
	saveBound: {
		mode: "pixels",
		maxPixels: 10404496,
		quote: {
			line: 80,
			quote:
				'Also accepts resolution keywords (`2K`, `3K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `3686400-10404496`, i.e. `2560x1440` to `3072x3072x1.1025`, aspect ratio `[1/16, 16]`). `1K`, `4K`, and `size="auto"` are not supported.',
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
				line: 130,
				quote: "Image resolution",
			},
			values: ["2K", "3K"],
			default: "2K",
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 80,
				quote:
					'Also accepts resolution keywords (`2K`, `3K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `3686400-10404496`, i.e. `2560x1440` to `3072x3072x1.1025`, aspect ratio `[1/16, 16]`). `1K`, `4K`, and `size="auto"` are not supported.',
			},
			values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9", "9:21", "2K", "3K"],
			default: "1:1",
			preselect: "1:1",
			custom: {
				range: {
					minPixels: 3686400,
					maxPixels: 10404496,
					maxAspect: 16,
				},
				pending: "class not yet qualified: custom size",
			},
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 88,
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
				line: 118,
				quote:
					"Optional random seed (`-1` to `2147483647`) for best-effort reproducibility of generated content. Exact determinism is not guaranteed.",
			},
			min: -1,
			max: 2147483647,
			optional: true,
		},
		{
			wire: "metadata.output_format",
			kind: "enum",
			quote: {
				line: 153,
				quote: "Accepts `png` (default) or `jpeg`.",
			},
			values: ["png", "jpeg"],
			default: "png",
		},
		{
			wire: "metadata.tools",
			kind: "construct",
			quote: {
				line: 155,
				quote: "**metadata.tools (array)**",
			},
			gap: {
				state: "pending",
				reason: "uses nested object",
			},
		},
		{
			wire: "metadata.optimize_prompt_options",
			kind: "enum",
			quote: { line: 168, quote: "- `mode` (string): Optimization mode, supports `standard`" },
			values: ["standard"],
			optional: true,
		},
		{
			wire: "metadata.watermark",
			kind: "boolean",
			quote: {
				line: 213,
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
				line: 80,
				quote:
					'Also accepts resolution keywords (`2K`, `3K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `3686400-10404496`, i.e. `2560x1440` to `3072x3072x1.1025`, aspect ratio `[1/16, 16]`). `1K`, `4K`, and `size="auto"` are not supported.',
			},
		},
		{
			when: {
				size: "3K",
			},
			refuses: {
				"metadata.resolution": [
					{
						any: true,
					},
				],
			},
			quote: {
				line: 80,
				quote:
					'Also accepts resolution keywords (`2K`, `3K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `3686400-10404496`, i.e. `2560x1440` to `3072x3072x1.1025`, aspect ratio `[1/16, 16]`). `1K`, `4K`, and `size="auto"` are not supported.',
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
				line: 80,
				quote:
					'Also accepts resolution keywords (`2K`, `3K`) or explicit `WIDTHxHEIGHT` pixels (total pixels `3686400-10404496`, i.e. `2560x1440` to `3072x3072x1.1025`, aspect ratio `[1/16, 16]`). `1K`, `4K`, and `size="auto"` are not supported.',
			},
		},
	],
	recorded: [],
	sequential: {
		max: 15,
		references: 13,
		total: 15,
		countAlone: {
			line: 94,
			quote:
				'- To generate multiple images in one request, you must also set `metadata.sequential_image_generation: "auto"` and `metadata.sequential_image_generation_options: {"max_images": <count>}`. Passing `n > 1` alone does not automatically enable sequential mode',
		},
		auto: { line: 184, quote: "- `auto`: Enable sequential mode, can generate multiple images" },
		maxImages: {
			line: 201,
			quote:
				"- `max_images` (integer): Specify the maximum number of images to generate, Range: 1-15 (combined with reference images must be ≤ 15)",
		},
		totalQuote: { line: 192, quote: "- Total reference images + generated images must be ≤ 15" },
	},
};

// The four December 19 edits removed Lite from the model list and example.
// The shared fields and constraints below that list did not change.
export const seedream50LitePage: AdmittedPage = {
	...seedream50Page,
	// Lines 12, 42 and 325 name Lite. Restoring toapis.com and toapis.cn in the API URLs
	// recovers the 2026-12-04 page (POST at 5, status at 223) on the historical origin.
	// SHA-256 5778d12d9702e0731c321b747ba644b83633f85bd82a05904a48bbe62a6e3b9c.
	accessed: "2026-12-09",
	markdownSha256: "d18e46bb8782f56e10e99a7bcff4c22a4b8c0d4213e20c3d606b64a8ebb99b07",
	models: ["doubao-seedream-5-0-lite"],
};

// The tool example at 159 appears on one text request with n = 1 (319–335).
// The ordinary examples omit tools (283–317). Search on edits and sets is inferred from the shared field.
export const seedreamSearchRule = {
	id: "toapis doubao-seedream-5-0 tools",
	model: "doubao-seedream-5-0",
	operations: ["text-to-image", "reference-image-edit", "sequential-image-set"],
	source: "catalog",
	schemaSha256: "b723fa0966ed71bb14cab5be0646083c3892bd40a6a80ff18f15d07d9cbf60e5",
	field: "tools",
	constructs: ["nested object"],
	quote: '"tools": [{ "type": "web_search" }]',
	check: (value) => {
		const tool: unknown = Array.isArray(value) && value.length === 1 ? value[0] : null;
		return typeof tool === "object" &&
			tool !== null &&
			!Array.isArray(tool) &&
			Object.keys(tool).length === 1 &&
			Object.hasOwn(tool, "type") &&
			"type" in tool &&
			tool.type === "web_search"
			? null
			: "requires exactly one web_search tool";
	},
} as const satisfies ReviewedRule;

export const seedreamSearchSchema = {
	type: "array",
	minItems: 1,
	maxItems: 1,
	items: { type: "object" },
	description: seedreamSearchRule.quote,
} as const;
