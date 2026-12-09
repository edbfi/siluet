import type { AdmittedPage } from "./descriptor";

/** ToAPIs' GPT-Image-2.6 Official page, typed in full (G10a). Each quote is its line on the page. */
export const gptImage26OfficialPage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2.6-official/generation",
	accessed: "2026-12-09",
	markdownSha256: "ddd794f12ae489e66f6c70f2ed429625de63668274f8c41688b0c88e70598c02",
	models: ["gpt-image-2.6-flare-official", "gpt-image-2.6-sunburst-official"],
	status: {
		names: [
			{
				line: 53,
				quote: "--url https://api.toapis.com/v1/images/generations/TASK_ID \\",
			},
		],
		links: [
			{
				line: 57,
				quote:
					"The submit response is `pending`. Polling may show `queued` or `in_progress`, ending in `completed` or `failed`. On `completed` read the platform-hosted result URL from `result.data[].url`; on `failed` read `error`. Poll the same task ID every few seconds; high-quality generation can take several minutes, so do not resubmit while waiting. See the [image task status API](/docs/en/api-reference/tasks/image-status) for all fields.",
			},
		],
	},
	edit: {
		max: 16,
		countQuote: {
			line: 121,
			quote:
				"For image-to-image editing, add `image_urls` (the `reference_images` alias is also accepted) to the same JSON request, up to 16 images. URLs must be reachable by the server; local file uploads and base64 are not accepted. You can get URLs through the [image upload API](/docs/en/api-reference/uploads/images) first. Supports `png`, `jpeg`, and `webp`, up to `30 MB` per reference image (platform limit; official model limit is `50 MB`). Reference images are billed as image input tokens.",
		},
		file: { maxBytes: 30000000 },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 95,
		quote: "Generates 1 to 4 images per request. `n` must be `1` when `output_format` is `svg`.",
	},
	d4: {
		state: "open-absent",
	},
	count: 1,
	saveBound: {
		mode: "pixels",
		maxPixels: 8294400,
		quote: {
			line: 77,
			quote:
				"Supports `auto`, 15 aspect-ratio names (`1:1`, `3:2`, `2:3`, `4:3`, `3:4`, `5:4`, `4:5`, `16:9`, `9:16`, `2:1`, `1:2`, `3:1`, `1:3`, `21:9`, `9:21`), or pixel sizes (such as `1024x1024`, `1536x1024`). For GIF output see the GIF section for size semantics. Pixel dimensions must be multiples of 16 on both sides (minimum 16), each side must not exceed 3840, the long-to-short side ratio must not exceed 3:1, and total pixels must be between 655,360 and 8,294,400; sizes beyond 2560x1440 are experimental.",
		},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 71,
				quote:
					"Image description, up to `32,000` characters. With reference or markup images, describe what to keep and what to change.",
			},
			maxLength: 32000,
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 77,
				quote:
					"Supports `auto`, 15 aspect-ratio names (`1:1`, `3:2`, `2:3`, `4:3`, `3:4`, `5:4`, `4:5`, `16:9`, `9:16`, `2:1`, `1:2`, `3:1`, `1:3`, `21:9`, `9:21`), or pixel sizes (such as `1024x1024`, `1536x1024`). For GIF output see the GIF section for size semantics. Pixel dimensions must be multiples of 16 on both sides (minimum 16), each side must not exceed 3840, the long-to-short side ratio must not exceed 3:1, and total pixels must be between 655,360 and 8,294,400; sizes beyond 2560x1440 are experimental.",
			},
			values: [
				"auto",
				"1:1",
				"3:2",
				"2:3",
				"4:3",
				"3:4",
				"5:4",
				"4:5",
				"16:9",
				"9:16",
				"21:9",
				"2:1",
				"1:2",
				"3:1",
				"1:3",
				"9:21",
			],
			default: "auto",
			custom: {
				range: {
					multipleOf: 16,
					maxSide: 3840,
					maxAspect: 3,
					minPixels: 655360,
					maxPixels: 8294400,
				},
				pending: "class not yet qualified: custom size",
			},
		},
		{
			wire: "resolution",
			kind: "enum",
			quote: {
				line: 83,
				quote:
					"Resolution tier `1k` / `2k` / `4k` (case-insensitive; defaults to `1k` when omitted without an explicit pixel `size`). When set explicitly it takes precedence over the tier inferred from `size`. The tier affects actual token usage and latency.",
			},
			values: ["1k", "2k", "4k"],
			default: "1k",
		},
		{
			wire: "quality",
			kind: "enum",
			quote: {
				line: 89,
				quote:
					"Six tiers: `auto`, `low`, `medium`, `high`, `xhigh`, `max`. `auto` lets the model pick the tier per request. Quality affects actual token usage and latency.",
			},
			values: ["auto", "low", "medium", "high", "xhigh", "max"],
			default: "medium",
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 95,
				quote:
					"Generates 1 to 4 images per request. `n` must be `1` when `output_format` is `svg`.",
			},
			min: 1,
			max: 4,
			default: 1,
		},
		{
			wire: "output_format",
			kind: "enum",
			quote: {
				line: 99,
				quote:
					"Output format `png` / `jpeg` / `webp` / `gif` / `svg`. Uses the model default when omitted. See the GIF and SVG sections for their extra parameters and restrictions.",
			},
			values: ["png", "jpeg", "webp"],
			preselect: "png",
		},
		{
			wire: "output_compression",
			kind: "integer",
			quote: {
				line: 103,
				quote: "Compression level 0-100, applies to `jpeg` and `webp` output only.",
			},
			min: 0,
			max: 100,
			preselect: 100,
		},
		{
			wire: "background",
			kind: "enum",
			quote: {
				line: 107,
				quote:
					"`transparent` / `opaque` / `auto`. Explicit transparency only applies to `png` / `webp` output; `svg` is transparent by default.",
			},
			values: ["transparent", "opaque", "auto"],
			optional: true,
		},
		{
			wire: "moderation",
			kind: "enum",
			quote: {
				line: 113,
				quote: "Content moderation level `auto` / `low`; defaults to `low`.",
			},
			values: ["auto", "low"],
			default: "low",
		},
		{
			wire: "complexity",
			kind: "enum",
			quote: {
				line: 117,
				quote:
					"Generation complexity `low` / `medium` / `high`; defaults to `high` when omitted. Not billed separately.",
			},
			values: ["low", "medium", "high"],
			preselect: "high",
		},
	],
	// Siluet omits resolution with a custom size so the dimensions determine the tier.
	// The provider gives an explicit resolution precedence over its inferred tier.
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
				line: 83,
				quote:
					"Resolution tier `1k` / `2k` / `4k` (case-insensitive; defaults to `1k` when omitted without an explicit pixel `size`). When set explicitly it takes precedence over the tier inferred from `size`. The tier affects actual token usage and latency.",
			},
		},
		{
			when: {
				output_format: "png",
			},
			refuses: {
				output_compression: [
					{
						any: true,
					},
				],
			},
			quote: {
				line: 103,
				quote: "Compression level 0-100, applies to `jpeg` and `webp` output only.",
			},
		},
		{
			when: {
				background: "transparent",
			},
			refuses: {
				output_format: ["jpeg"],
			},
			quote: {
				line: 107,
				quote:
					"`transparent` / `opaque` / `auto`. Explicit transparency only applies to `png` / `webp` output; `svg` is transparent by default.",
			},
		},
	],
	recorded: [],
};
