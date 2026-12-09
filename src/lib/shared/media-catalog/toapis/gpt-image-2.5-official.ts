import type { AdmittedPage } from "./descriptor";

/** ToAPIs' GPT-Image-2.5 Official page, typed in full (G10a). Each quote is its line on the page. */
export const gptImage25OfficialPage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2.5-official/generation",
	accessed: "2026-12-09",
	markdownSha256: "93add241f71685fa40c3d2d3979f3428be7f82f3346bd6e55dfdac04e502de8a",
	models: ["gpt-image-2.5-flare-official", "gpt-image-2.5-sunburst-official"],
	status: {
		names: [
			{
				line: 52,
				quote: "--url https://api.toapis.com/v1/images/generations/TASK_ID \\",
			},
		],
		links: [
			{
				line: 56,
				quote:
					"Submission returns `pending`. Polling may return `queued` or `in_progress`, followed by `completed` or `failed`. On `completed`, read the hosted result URLs from `result.data[].url`. On `failed`, read `error`. Poll the same task ID every few seconds. High-quality generation can take several minutes; keep polling instead of submitting duplicate requests. See the [image task status API](/docs/en/api-reference/tasks/image-status) for the complete response fields.",
			},
		],
	},
	edit: {
		max: 16,
		countQuote: {
			line: 118,
			quote:
				"For image-to-image requests, add `image_urls` (or the `reference_images` alias) to the same JSON generation request. Up to **16 images**, publicly accessible URLs only (base64 and local file uploads are not supported), max 30 MB per reference image (platform limit; model official limit is 50 MB), supporting PNG, JPEG, and WebP. You can obtain URLs through the [image upload API](/docs/en/api-reference/uploads/images). Reference images incur image input token charges. Submission and polling use the same asynchronous flow.",
		},
		file: { maxBytes: 30000000 },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 110,
		quote: "The Official tier currently generates one image per request. Use `1`.",
	},
	d4: {
		state: "open-absent",
	},
	count: 1,
	saveBound: {
		mode: "pixels",
		maxPixels: 8294400,
		quote: {
			line: 82,
			quote:
				"Supports pixel dimensions (such as `1024x1024`, `1536x1024`, or `1024x1536`), aspect ratios (`1:1`, `3:2`, `2:3`, `4:3`, `3:4`, `5:4`, `4:5`, `16:9`, `9:16`, `2:1`, `1:2`, `3:1`, `1:3`, `21:9`, `9:21`), or `auto`. Custom pixel sizes must have both sides divisible by 16, max edge 3,840, max aspect ratio 3:1, and total pixels between 655,360 and 8,294,400. Explicit pixel sizes do not require an additional `resolution` field.",
		},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 70,
				quote:
					"Describe the image (maximum 32,000 characters for GPT image models). For reference-image requests, describe what to preserve and change.",
			},
			maxLength: 32000,
		},
		{
			wire: "quality",
			kind: "enum",
			quote: {
				line: 76,
				quote:
					"Supports `auto`, `low`, `medium`, `high`, `xhigh`, and `max`. With `auto`, the model selects the quality level for each request automatically. Quality and dimensions affect actual token usage and processing time.",
			},
			values: ["auto", "low", "medium", "high", "xhigh", "max"],
			default: "high",
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 82,
				quote:
					"Supports pixel dimensions (such as `1024x1024`, `1536x1024`, or `1024x1536`), aspect ratios (`1:1`, `3:2`, `2:3`, `4:3`, `3:4`, `5:4`, `4:5`, `16:9`, `9:16`, `2:1`, `1:2`, `3:1`, `1:3`, `21:9`, `9:21`), or `auto`. Custom pixel sizes must have both sides divisible by 16, max edge 3,840, max aspect ratio 3:1, and total pixels between 655,360 and 8,294,400. Explicit pixel sizes do not require an additional `resolution` field.",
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
			default: "1024x1024",
			preselect: "1:1",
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
				line: 86,
				quote:
					"Optional resolution tier `1K`, `2K`, or `4K` (lowercase accepted). Used to compute pixel dimensions when `size` is an aspect ratio; omit when passing explicit `WIDTHxHEIGHT` pixel dimensions.",
			},
			values: ["1K", "2K", "4K"],
		},
		{
			wire: "background",
			kind: "enum",
			quote: {
				line: 92,
				quote:
					"Background style: `auto` (default), `transparent`, or `opaque`. Transparent backgrounds require `png` or `webp` output.",
			},
			values: ["auto", "transparent", "opaque"],
			default: "auto",
		},
		{
			wire: "output_format",
			kind: "enum",
			quote: {
				line: 98,
				quote:
					"Output format: `png` (default), `jpeg`, or `webp`. Currently only `png` and `jpeg` are output (`webp` requests automatically fall back to `png`).",
			},
			values: ["png", "jpeg", "webp"],
			default: "png",
		},
		{
			wire: "output_compression",
			kind: "integer",
			quote: {
				line: 104,
				quote:
					"Compression level `0-100` (default `100`), applies only to `jpeg` and `webp` outputs.",
			},
			min: 0,
			max: 100,
			default: 100,
			preselect: 100,
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 110,
				quote: "The Official tier currently generates one image per request. Use `1`.",
			},
			min: 1,
			max: 1,
			default: 1,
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
				line: 86,
				quote:
					"Optional resolution tier `1K`, `2K`, or `4K` (lowercase accepted). Used to compute pixel dimensions when `size` is an aspect ratio; omit when passing explicit `WIDTHxHEIGHT` pixel dimensions.",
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
				line: 104,
				quote:
					"Compression level `0-100` (default `100`), applies only to `jpeg` and `webp` outputs.",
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
				line: 92,
				quote:
					"Background style: `auto` (default), `transparent`, or `opaque`. Transparent backgrounds require `png` or `webp` output.",
			},
		},
	],
	recorded: [],
};
