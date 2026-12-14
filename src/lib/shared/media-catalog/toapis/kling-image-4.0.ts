import type { AdmittedPage } from "./descriptor";

/**
 * ToAPIs' Kling Image 4.0 page, typed in full (G10a). Each quote is its line on the page.
 * Reviewed 2026-12-09: `n` now accepts 1 to 9, defaults to 1 and results read `result.data[]`.
 * Images offers 1–9 from 1 (`image-counts.ts`); `count` is what a draft without Images sends.
 */
export const klingImage40Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/kling-image-4.0/generation",
	accessed: "2026-12-09",
	markdownSha256: "46a2bf71ee5f1bc521ee6400737bd494cefe0b16abab85d49168fa338e59c89c",
	models: ["kling-image-4.0"],
	status: {
		names: [
			{
				line: 90,
				quote: 'curl "https://api.toapis.com/v1/images/generations/TASK_ID" \\',
			},
		],
		links: [
			{
				line: 87,
				quote:
					"Use the returned `id` and the same API key to [query the image task](/docs/en/api-reference/tasks/image-status). Keep polling while the status is `queued` or `in_progress`. On `completed`, read the generated image URLs from `result.data[].url`. On `failed`, check `error`.",
			},
		],
	},
	edit: {
		max: 10,
		countQuote: {
			line: 69,
			quote:
				"Up to 10 reference images. Use `@image_1`, `@image_2`, and so on in the prompt to describe each image's role in array order. Each entry must be an HTTP or HTTPS image URL the service can reach. For local files, use the [Upload Image API](/docs/en/api-reference/uploads/images) to get a URL.",
		},
		file: { maxBytes: 30000000, minSide: 300, maxAspect: 2.5 },
		fileQuote: {
			line: 71,
			quote:
				"Use JPG, JPEG, or PNG files up to 30 MB each. Both dimensions must be at least 300 pixels, with an aspect ratio between `2:5` and `5:2`.",
		},
		order: true,
		prompt: {
			from: 8,
			maxCodePoints: 4200,
			quote: {
				line: 39,
				quote:
					"Describe the image to generate or the changes to make to the reference images. Supply non-blank text (official limit: up to 50,000 English / 21,000 non-English characters with 7 or fewer reference images; up to 10,000 English / 4,200 non-English characters with 8-10 reference images).",
			},
		},
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 65,
		quote:
			"Number of images to generate. Accepts an integer from `1` to `9` (default `1`). Omit this field to generate 1 image; values outside `1`-`9` or non-integers are rejected.",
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
				line: 39,
				quote:
					"Describe the image to generate or the changes to make to the reference images. Supply non-blank text (official limit: up to 50,000 English / 21,000 non-English characters with 7 or fewer reference images; up to 10,000 English / 4,200 non-English characters with 8-10 reference images).",
			},
			maxLength: 21000,
			gap: {
				state: "unknown",
				reason: "the limit depends on the prompt's language (50,000 English, 21,000 other)",
				question: 11,
			},
		},
		{
			wire: "resolution",
			kind: "enum",
			quote: {
				line: 45,
				quote: 'Allowed values: ["2K","4K","8K"]',
			},
			values: ["2K", "4K", "8K"],
			default: "2K",
			held: {
				values: ["8K"],
				slice: "G13d",
				reason: "G13d: 8K is held because only the standard 20 MP Gallery profile is qualified",
			},
		},
		{
			wire: "aspect_ratio",
			kind: "enum",
			quote: {
				line: 53,
				quote: 'Allowed values: ["auto","16:9","9:16","1:1","4:3","3:4","3:2","2:3","21:9"]',
			},
			values: ["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9"],
			default: "auto",
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 65,
				quote:
					"Number of images to generate. Accepts an integer from `1` to `9` (default `1`). Omit this field to generate 1 image; values outside `1`-`9` or non-integers are rejected.",
			},
			min: 1,
			max: 9,
			default: 1,
		},
	],
	combinations: [],
	recorded: [
		{
			wire: "size",
			quote: {
				line: 59,
				quote:
					"Alias for `aspect_ratio` with the same allowed values. If you send both fields, their values must match.",
			},
			reason: "alias",
		},
		{
			wire: "callback_url",
			quote: {
				line: 79,
				quote:
					"Optional callback URL for the finished task. With a configured [Token task webhook](/docs/en/api-reference/webhooks/task-webhooks), the URL must use the same scheme, host, and port as the default URL. Omit this field to use the Token's enabled default.",
			},
			reason: "callback",
		},
	],
};
