import { qwenNegativePromptKey } from "../../image-studio/qwen-negative-prompt";
import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Qwen Image 3.0 page, typed in full (G10a). Each quote is its line on the page. */
export const qwenImage30Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/qwen-image-3.0/generation",
	accessed: "2026-12-09",
	markdownSha256: "f60fb7ea3738e2787d486ea88fa242c5c6d8d38383070326f0387bf3f1a61619",
	models: ["qwen-image-3.0", "qwen-image-3.0-pro"],
	status: {
		names: [
			{
				line: 310,
				quote: "--url https://api.toapis.com/v1/images/generations/task_img_abc123def456 \\",
			},
		],
		links: [
			{
				line: 111,
				quote:
					"Your order ID, transaction ID, or other business identifier. Returned in the response and can be used to query the task via [Get Image Task Status](/docs/en/api-reference/tasks/image-status).",
			},
			{
				line: 314,
				quote:
					"See [Get Image Task Status](/docs/en/api-reference/tasks/image-status) for response fields and polling guidance.",
			},
		],
	},
	edit: {
		max: 3,
		countQuote: { line: 94, quote: "- Maximum 3 images" },
		file: { maxBytes: 10000000, minSide: 384, maxSide: 3072 },
		fileQuote: {
			line: 97,
			quote:
				"- Official model image specs: JPG, JPEG, PNG, WebP, BMP, or TIFF (GIF/SVG unsupported); 384-3072 px per side; max 10 MB per image",
		},
		directPrompt: { line: 134, quote: "- `agent`: Agent expansion, text-to-image only" },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 84,
		quote: "Number of images to generate. This is fixed at `1`.",
	},
	d4: {
		state: "open-absent",
	},
	count: 1,
	saveBound: {
		mode: "pixels",
		maxPixels: 4194304,
		quote: {
			line: 61,
			quote:
				"Explicit pixel sizes are also accepted as `WIDTH*HEIGHT` or `WIDTHxHEIGHT`. The total pixel area must be between `512*512` and `2048*2048`, and the aspect ratio must be between `1:8` and `8:1`.",
		},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 53,
				quote:
					"Text description or editing instruction. The value cannot be empty. Official specifications support up to 4,500 tokens (excess text will be truncated).",
			},
			gap: {
				state: "unknown",
				reason: "character limit not documented; prompts truncate at 4,500 tokens",
				question: 10,
			},
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 59,
				quote: "`1:1`, `4:3`, `3:4`, `16:9`, `9:16`, `3:2`, `2:3`",
			},
			values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"],
			preselect: "1:1",
			custom: {
				range: {
					minPixels: 262144,
					maxPixels: 4194304,
					maxAspect: 8,
				},
				pending: "class not yet qualified: custom size",
			},
			unlisted: {
				reason: "ratio names given as recommended values only",
				values: "other ratio names",
			},
		},
		{
			wire: "resolution",
			kind: "enum",
			quote: {
				line: 73,
				quote: "Resolution tier used when `size` is an aspect ratio:",
			},
			values: ["1K", "2K"],
			default: "1K",
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 84,
				quote: "Number of images to generate. This is fixed at `1`.",
			},
			min: 1,
			max: 1,
			default: 1,
		},
		{
			wire: "watermark",
			kind: "boolean",
			quote: {
				line: 107,
				quote:
					"Whether to add a watermark. Also supported as `metadata.watermark`; top-level `watermark` takes precedence when both are set.",
			},
			default: false,
		},
		{
			wire: "metadata.prompt_extend",
			kind: "boolean",
			quote: {
				line: 127,
				quote: "Whether to automatically optimize and expand the prompt.",
			},
			default: true,
		},
		{
			wire: "metadata.prompt_extend_mode",
			kind: "enum",
			quote: {
				line: 134,
				quote: "- `agent`: Agent expansion, text-to-image only",
			},
			values: ["direct", "agent"],
			optional: true,
		},
		{
			wire: "metadata.negative_prompt",
			kind: "free-text",
			quote: {
				line: 140,
				quote:
					"Negative prompt describing content to avoid. Official limit is up to 500 characters.",
			},
			// Siluet counts Unicode code points. ToAPIs leaves its character-counting unit unspecified.
			maxLength: 500,
			// The standard text examples at lines 197–212 and 266–282 send and omit it.
			optional: true,
			offerOn: qwenNegativePromptKey,
			gap: {
				state: "unknown",
				reason: "free text: question 6",
				question: 6,
			},
		},
		{
			wire: "metadata.seed",
			kind: "integer",
			quote: {
				line: 144,
				quote:
					"Optional positive random seed (official range `1`-`2147483647`; takes effect only when strictly greater than `0`). Helps produce similar results, but does not guarantee identical output.",
			},
			min: 1,
			max: 2147483647,
			optional: true,
		},
	],
	combinations: [
		{
			when: {
				size: {
					custom: true,
				},
			},
			refuses: {
				resolution: [
					{
						any: true,
					},
				],
			},
			quote: {
				line: 73,
				quote: "Resolution tier used when `size` is an aspect ratio:",
			},
		},
	],
	recorded: [
		{
			wire: "aspect_ratio",
			quote: {
				line: 67,
				quote:
					"Ratio alias for `size` accepting the 7 supported ratios above. If both `size` and `aspect_ratio` are provided, `size` takes precedence.",
			},
			reason: "alias",
		},
		{
			wire: "metadata.resolution",
			quote: {
				line: 78,
				quote: "`metadata.resolution` is also accepted, but the top-level field is recommended.",
			},
			reason: "alias",
		},
		{
			wire: "metadata.watermark",
			quote: {
				line: 150,
				quote: "Whether to add a watermark (overridden if top-level `watermark` is provided).",
			},
			reason: "alias",
		},
		{
			wire: "client_business_id",
			quote: {
				line: 111,
				quote:
					"Your order ID, transaction ID, or other business identifier. Returned in the response and can be used to query the task via [Get Image Task Status](/docs/en/api-reference/tasks/image-status).",
			},
			reason: "business identifier",
		},
		{
			wire: "callback_url",
			quote: {
				line: 115,
				quote:
					"Optional task completion webhook URL. Requires a configured and enabled [Task Webhook](/docs/en/api-reference/webhooks/task-webhooks) on the API token.",
			},
			reason: "callback",
		},
	],
};
