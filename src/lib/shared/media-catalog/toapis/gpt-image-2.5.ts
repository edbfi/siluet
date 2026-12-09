import type { AdmittedPage } from "./descriptor";

/** ToAPIs' GPT-Image-2.5 page, typed in full (G10a). Each quote is its line on the page. */
export const gptImage25Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2.5/generation",
	accessed: "2026-12-09",
	markdownSha256: "26dd05d63beb2c638739442dc73131e467b98a7b8d70819578f0ae0db05dd51b",
	models: ["gpt-image-2.5-flare", "gpt-image-2.5-sunburst"],
	status: {
		names: [
			{
				line: 59,
				quote: "--url https://api.toapis.com/v1/images/generations/TASK_ID \\",
			},
		],
		links: [
			{
				line: 63,
				quote:
					"A task moves through `pending`, `queued`, and `in_progress`, and finally reaches `completed` or `failed`. On `completed`, read the image URL from `result.data`; on `failed`, read `error`. Poll every few seconds. The full set of fields is documented in [Image Task Status](/docs/en/api-reference/tasks/image-status).",
			},
		],
	},
	edit: {
		max: 10,
		countQuote: {
			line: 119,
			quote:
				"Optional list of reference image URLs for image-to-image generation (up to 10 images). The images must be reachable by the server. Only image URLs are supported: local file uploads and base64 images are not accepted. Maximum 20 MB per reference image (platform limit; model official limit is 50 MB); supports PNG, JPEG, and WebP. For local images, obtain a URL first through the [Upload Image API](/docs/en/api-reference/uploads/images).",
		},
		file: { maxBytes: 20000000 },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 115,
		quote: "Use `1` per request to generate one image.",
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
				line: 79,
				quote:
					"Description of the image (maximum 32,000 characters for GPT image models). When you use reference images, describe the subject to keep and the content to change.",
			},
			maxLength: 32000,
		},
		{
			wire: "quality",
			kind: "enum",
			quote: {
				line: 85,
				quote:
					'Default is `high` (you can omit this parameter or pass `"high"`). Accepted enum values are `auto`, `low`, `medium`, `high`, `xhigh`, and `max`; invalid strings may return a `400` error. The standard tier runs at `high` quality by default.',
			},
			values: ["auto", "low", "medium", "high", "xhigh", "max"],
			default: "high",
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 93,
				quote:
					"Aspect ratio, for example `1:1`, `3:2`, `2:3`, `4:3`, `3:4`, `5:4`, `4:5`, `16:9`, `9:16`, `21:9`.",
			},
			values: ["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "21:9"],
			default: "1:1",
			unlisted: {
				reason: "ratio names given as examples only",
				values: "other ratio names",
			},
		},
		{
			wire: "resolution",
			kind: "enum",
			quote: {
				line: 103,
				quote:
					"Resolution tier. `1K`, `2K`, and `4K` are supported, and lowercase values are also accepted. This field determines the pricing tier for the standard tier.",
			},
			values: ["1K", "2K", "4K"],
			default: "1K",
		},
		{
			wire: "background",
			kind: "enum",
			quote: {
				line: 107,
				quote:
					'Optional background setting. Set `"transparent"` to generate an image with a transparent background. Omit this field for normal image generation.',
			},
			values: ["transparent"],
			optional: true,
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 115,
				quote: "Use `1` per request to generate one image.",
			},
			min: 1,
			max: 1,
			default: 1,
		},
	],
	combinations: [],
	recorded: [],
};
