import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Grok Image page, typed in full (G10a). Each quote is its line on the page. */
export const grokImagePage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/grok-image/generation",
	accessed: "2026-12-09",
	markdownSha256: "a746145ffb6486867aa1ca13f72d70ef31b2461f012e5bb66f4ed4da2aec0bae",
	models: ["grok-image", "grok-image-2.0"],
	status: {
		names: [
			{
				line: 302,
				quote: "--url https://api.toapis.com/v1/images/generations/tsk_img_abc123def456 \\",
			},
		],
		links: [
			{
				line: 306,
				quote:
					"See [Get Image Task Status](/docs/en/api-reference/tasks/image-status) for full response fields and polling guidance.",
			},
		],
	},
	edit: {
		max: 5,
		countQuote: { line: 121, quote: "- Maximum 5 images" },
		file: { maxBytes: 30000000 },
		fileQuote: {
			line: 122,
			quote: "- Recommended up to 10MB per image (platform upload and mirroring limit is 30 MB)",
		},
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 99,
		quote: "Currently only `1` is supported",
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
				line: 48,
				quote: "Non-empty text description for image generation.",
			},
			gap: {
				state: "unknown",
				reason: "prompt limit not documented",
				question: 10,
			},
		},
		{
			wire: "aspect_ratio",
			kind: "enum",
			quote: {
				line: 56,
				quote: "Image aspect ratio (`ratio` is also accepted as an alias).",
			},
			values: ["1:1", "2:3", "3:4", "3:2", "4:3", "16:9", "9:16"],
			default: "1:1",
		},
		{
			wire: "resolution",
			kind: "enum",
			quote: {
				line: 79,
				quote:
					"Official xAI API supports `1k` and `2k`; ToAPIs currently enables `1k` only (roughly 1 megapixel output).",
			},
			values: ["1k"],
			default: "1k",
		},
		{
			wire: "quality",
			kind: "enum",
			quote: {
				line: 85,
				quote: "Output quality tier. Only supported by `grok-image-2.0`",
			},
			values: ["low", "medium"],
			default: "low",
			models: ["grok-image-2.0"],
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 99,
				quote: "Currently only `1` is supported",
			},
			min: 1,
			max: 1,
			default: 1,
		},
	],
	combinations: [],
	recorded: [
		{
			wire: "size",
			quote: {
				line: 71,
				quote:
					"Output resolution tier or explicit pixel size (such as `1024x1024`). Currently ToAPIs defaults to and enables `1k` only (paired with `resolution`; explicit pixel sizes are mapped to their tier).",
			},
			reason: "alias",
		},
		{
			wire: "response_format",
			quote: {
				line: 109,
				quote:
					"Response format parameter; accepts `url` (default) or `b64_json`. Asynchronous task results are always returned as image URLs in `result.data[].url` when querying the task.",
			},
			reason: "fixed",
		},
		{
			wire: "client_business_id",
			quote: {
				line: 133,
				quote:
					"Optional client-side business identifier. Can be used to query tasks and track idempotency via the task endpoint.",
			},
			reason: "business identifier",
		},
		{
			wire: "callback_url",
			quote: {
				line: 137,
				quote:
					"Optional task completion webhook URL. Requires a configured and enabled [Task Webhook](/docs/en/api-reference/webhooks/task-webhooks) on the API token.",
			},
			reason: "callback",
		},
	],
};
