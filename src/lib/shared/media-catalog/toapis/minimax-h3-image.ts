import type { AdmittedPage } from "./descriptor";

/** ToAPIs' MiniMax H3 Image page, typed in full (G10a). Each quote is its line on the page. */
export const minimaxH3ImagePage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/minimax-h3-image/generation",
	accessed: "2026-12-09",
	markdownSha256: "3c5ec2e24dd60a2d99e18f844b94baa505ad03c4576e7f10e3654bcbc3317a84",
	models: ["minimax-h3-image"],
	status: {
		names: [
			{
				line: 161,
				quote:
					"Keep the `id` and query via `GET /v1/images/generations/{task_id}`; `GET /v1/tasks/{task_id}` also works. Poll at intervals of at least 5-10 seconds with jitter, and respect `Retry-After` on `429`. Stopping your local wait does not cancel the task; keep querying the original task instead of resubmitting.",
			},
		],
		links: [
			{
				line: 11,
				quote:
					"Use `minimax-h3-image` to generate images, or pass reference images for editing. Both `POST /v1/images/generations` and `POST /v1/images/edits` are supported (`/edits` requires at least 1 reference image). The API returns a task `id` first; fetch results via [Image task status](/docs/en/api-reference/tasks/image-status). For the model overview and billing notes, see the Chinese model guide.",
			},
			{
				line: 171,
				quote:
					"For the full response and settlement fields see [Image task status](/docs/en/api-reference/tasks/image-status).",
			},
		],
	},
	edit: {
		max: 16,
		countQuote: {
			line: 63,
			quote:
				"Optional list of reference image URLs, up to 16 (also accepted via `reference_images`). Use accessible HTTP(S) URLs; credentials embedded in the URL are not allowed, and Base64 or data URIs are not supported. Requests with reference images are processed as edits and always enable prompt enhancement.",
		},
		file: { maxBytes: 30000000, minSide: 128, maxSide: 8192 },
		fileQuote: {
			line: 65,
			quote:
				"Official model requirements: JPG, JPEG, PNG, WebP, HEIC, or HEIF; 128-8192 px per side; up to 64 MiB per image. Platform limit: up to 30 MB per image when uploaded via ToAPIs or fetched from a URL.",
		},
		fixed: { disable_prompt_enhanced: false },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 37,
		quote:
			"Number of images to generate, range 1-10 (defaults to `1` when omitted; passing `0` returns `400`). The actual number of successful images may be lower than requested.",
	},
	d4: {
		state: "open-absent",
	},
	count: 1,
	saveBound: {
		mode: "pixels",
		maxPixels: 20000000,
		quote: {
			line: 43,
			quote:
				"When omitted or set to `auto`, dimensions are determined by `resolution` and `aspect_ratio`. You may also pass explicit pixel dimensions such as `1024x1024`: width and height must be positive integers, total pixels in the range 655360-20000000, and the aspect ratio must be between 1:3 and 3:1.",
		},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 31,
				quote:
					"Text description or editing instruction. Must contain 1-32000 Unicode characters after trimming whitespace, and cannot be blank only.",
			},
			maxLength: 32000,
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 37,
				quote:
					"Number of images to generate, range 1-10 (defaults to `1` when omitted; passing `0` returns `400`). The actual number of successful images may be lower than requested.",
			},
			min: 1,
			max: 10,
			default: 1,
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 43,
				quote:
					"When omitted or set to `auto`, dimensions are determined by `resolution` and `aspect_ratio`. You may also pass explicit pixel dimensions such as `1024x1024`: width and height must be positive integers, total pixels in the range 655360-20000000, and the aspect ratio must be between 1:3 and 3:1.",
			},
			values: ["auto"],
			default: "auto",
			optional: true,
			custom: {
				range: {
					minPixels: 655360,
					maxPixels: 20000000,
					maxAspect: 3,
				},
				pending: "class not yet qualified: custom size",
			},
		},
		{
			wire: "aspect_ratio",
			kind: "enum",
			quote: {
				line: 53,
				quote:
					"Supports `auto` or a `width:height` ratio such as `1:1`, `4:3`, `16:9`. Each component is an integer from 1-300 and the ratio must be between 1:3 and 3:1. Cannot be combined with explicit pixel `size`.",
			},
			values: ["auto"],
			default: "auto",
			preselect: "auto",
			customRatio: {
				maxComponent: 300,
				maxAspect: 3,
				pending: "class not yet qualified: typed custom ratio",
			},
		},
		{
			wire: "resolution",
			kind: "enum",
			quote: {
				line: 59,
				quote:
					"Only uppercase `1K`, `2K`, `4K`. This is a resolution tier, not fixed dimensions; the actual size is reported in the result's `size`. Cannot be combined with explicit pixel `size`.",
			},
			values: ["1K", "2K", "4K"],
			default: "4K",
		},
		{
			wire: "output_format",
			kind: "enum",
			quote: {
				line: 77,
				quote: "Supports `jpeg`, `jpg`, `png`, `webp`. `jpg` is equivalent to `jpeg`.",
			},
			values: ["jpeg", "jpg", "png", "webp"],
			default: "jpeg",
		},
		{
			wire: "output_compression",
			kind: "integer",
			quote: {
				line: 87,
				quote:
					"Optional compression quality, range 0-100. Higher values mean better quality and usually larger files. When omitted, the model default (around `95`) is used. Applies to JPEG and WebP only; PNG ignores this option.",
			},
			min: 0,
			max: 100,
			optional: true,
		},
		{
			wire: "disable_prompt_enhanced",
			kind: "boolean",
			quote: {
				line: 93,
				quote:
					"Whether to disable prompt enhancement. Only pure text-to-image requests may set `true`, and must also provide explicit pixel `size` or a fixed ratio. Cannot be `true` when reference images are passed. When disabled, only roughly the first 4,096 tokens take effect.",
			},
			default: false,
		},
		{
			wire: "aigc_watermark",
			kind: "boolean",
			quote: {
				line: 99,
				quote:
					"Whether to add a visible AIGC watermark. This switch does not control identifiers embedded in image file metadata.",
			},
			default: false,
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
				aspect_ratio: [
					{
						any: true,
					},
				],
			},
			quote: {
				line: 45,
				quote:
					"Explicit pixel `size` cannot be combined with `resolution` or `aspect_ratio`, even when they are `auto`. In this mode the `4K` default is not applied.",
			},
		},
		{
			when: {
				aspect_ratio: "auto",
			},
			refuses: {
				disable_prompt_enhanced: [true],
			},
			quote: {
				line: 93,
				quote:
					"Whether to disable prompt enhancement. Only pure text-to-image requests may set `true`, and must also provide explicit pixel `size` or a fixed ratio. Cannot be `true` when reference images are passed. When disabled, only roughly the first 4,096 tokens take effect.",
			},
		},
	],
	recorded: [
		{
			wire: "size",
			quote: {
				line: 47,
				quote:
					'Ratio notation such as `16:9` is also accepted and is equivalent to `aspect_ratio`. If both fields specify a ratio, they must match. For resolution tiers use `resolution`; do not write `size: "4K"`.',
			},
			reason: "alias",
		},
		{
			wire: "response_format",
			quote: {
				line: 83,
				quote:
					"Only `url` is supported. Image URLs are returned in the task result after completion, not in the submit response.",
			},
			reason: "fixed",
		},
		{
			wire: "client_business_id",
			quote: {
				line: 103,
				quote:
					"Optional client-side business identifier. Echoed in submit and query responses and can be used to query tasks via the status endpoint.",
			},
			reason: "business identifier",
		},
		{
			wire: "callback_url",
			quote: {
				line: 107,
				quote:
					"Optional task completion callback URL. Requires a configured token webhook, see [Task webhooks](/docs/en/api-reference/webhooks/task-webhooks).",
			},
			reason: "callback",
		},
	],
};
