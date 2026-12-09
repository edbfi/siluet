import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Vidu Image page, typed in full (G10a). Each quote is its line on the page. */
export const viduImagePage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/vidu-image/generation",
	accessed: "2026-12-09",
	markdownSha256: "76175119f4212b1662a60c1ccde0f2409619eed9ae92bfe8cba37c12bb8d95fb",
	models: ["vidu-image", "viduq2-fast", "viduq2-pro", "viduq3-fast"],
	status: {
		names: [
			{
				line: 289,
				quote: "`GET /v1/images/generations/{task_id}`",
			},
		],
		links: [
			{
				line: 291,
				quote:
					"See [Get Image Task Status](/docs/en/api-reference/tasks/image-status) for full polling guidance and fields.",
			},
		],
	},
	edit: {
		max: 14,
		countQuote: {
			line: 60,
			quote:
				"Optional reference image URL array (0-14 images; omit for text-to-image). Only HTTP/HTTPS URLs are accepted; base64 Data URIs are rejected.",
		},
		file: { maxBytes: 30000000, minSide: 128, maxAspect: 4 },
		fileQuote: {
			line: 66,
			quote:
				"- Max file size (platform): up to 30 MB when uploaded via ToAPIs or fetched from a URL",
		},
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 76,
		quote: "Number of images to generate. Only `1` is supported (defaults to `1` when omitted).",
	},
	d4: {
		state: "open-absent",
	},
	count: 1,
	saveBound: {
		mode: "tier",
		statement: "gallery",
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 56,
				quote: "Official Vidu reference-to-image limits support up to 2,000 characters.",
			},
			maxLength: 2000,
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 76,
				quote:
					"Number of images to generate. Only `1` is supported (defaults to `1` when omitted).",
			},
			min: 1,
			max: 1,
			default: 1,
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 82,
				quote: "Aspect ratio or explicit pixel size (for example `1024*1024` or `1024x1024`).",
			},
			values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"],
			default: "1:1",
			custom: {
				gap: {
					state: "unknown",
					reason: "explicit pixel sizes have no documented range",
					question: 11,
				},
			},
		},
		{
			wire: "resolution",
			kind: "enum",
			quote: {
				line: 106,
				quote:
					"`viduq2-fast` only supports `1K`; passing `2K` or `4K` with a ratio returns a `400` error. Also accepted as `metadata.resolution`, with top-level `resolution` taking precedence.",
			},
			values: ["1K", "2K", "4K"],
			default: "1K",
			valuesFor: {
				"viduq2-fast": ["1K"],
			},
		},
		{
			wire: "watermark",
			kind: "boolean",
			quote: {
				line: 112,
				quote:
					"Whether to add a watermark. Also accepted as `metadata.watermark`, with top-level `watermark` taking precedence.",
			},
			default: false,
		},
		{
			wire: "metadata.seed",
			kind: "integer",
			quote: {
				line: 136,
				quote:
					"Optional positive random seed (`> 0`). Takes effect only when strictly greater than `0`.",
			},
			min: 1,
			optional: true,
		},
	],
	combinations: [],
	recorded: [
		{
			wire: "aspect_ratio",
			quote: {
				line: 95,
				quote:
					"Ratio alias for `size` with the same supported ratio values. If both `size` and `aspect_ratio` are passed, `size` takes precedence.",
			},
			reason: "alias",
		},
		{
			wire: "metadata.resolution",
			quote: {
				line: 132,
				quote:
					"Backup resolution tier (takes effect when top-level `resolution` is not set). Supports `1K`, `2K`, or `4K` (`viduq2-fast` supports `1K` only).",
			},
			reason: "alias",
		},
		{
			wire: "metadata.watermark",
			quote: {
				line: 142,
				quote: "Backup watermark switch (takes effect when top-level `watermark` is not set).",
			},
			reason: "alias",
		},
		{
			wire: "client_business_id",
			quote: {
				line: 116,
				quote:
					"Optional client-side business identifier. When provided, it is returned in the response and can be used for status queries and idempotency.",
			},
			reason: "business identifier",
		},
		{
			wire: "callback_url",
			quote: {
				line: 120,
				quote:
					"Optional task completion webhook URL. Requires a configured and enabled [Task Webhook](/docs/en/api-reference/webhooks/task-webhooks) on the API token.",
			},
			reason: "callback",
		},
	],
};
