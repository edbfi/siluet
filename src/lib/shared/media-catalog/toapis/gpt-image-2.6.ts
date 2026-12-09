import type { AdmittedPage } from "./descriptor";

/** ToAPIs' GPT-Image-2.6 page, typed in full (G10a). Each quote is its line on the page. */
export const gptImage26Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2.6/generation",
	accessed: "2026-12-09",
	markdownSha256: "34f7772dc349e59db1cd510125504507d94010849d19f8c0ba96d7caa32a5e0e",
	models: ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"],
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
			line: 133,
			quote:
				"Optional list of reference image URLs, up to 10 images. The images must be reachable by the server. Only image URLs are supported: local file uploads and base64 images are not accepted. For local images, obtain a URL first through the [Upload Image API](/docs/en/api-reference/uploads/images).",
		},
		file: { maxBytes: 20000000 },
		fileQuote: {
			line: 135,
			quote:
				"Supports `jpeg`, `jpg`, `png`, and `webp`. Maximum `20 MB` per reference image (platform limit; official model limit is `50 MB`).",
		},
		followsAuto: {
			wire: "size",
			quote: {
				line: 93,
				quote:
					'Defaults to `1:1` when omitted. When `"auto"` is passed explicitly with reference images (`reference_images` or `image_urls`), the platform automatically detects the first reference image\'s aspect ratio (respecting EXIF orientation) and selects the closest supported ratio; without reference images or if detection fails, it falls back to `1:1`.',
			},
		},
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 107,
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
					"Description of the image, up to `32,000` characters. When you use reference images, describe the subject to keep and the content to change.",
			},
			maxLength: 32000,
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 91,
				quote:
					"Aspect ratio. Supported values: `auto`, `1:1`, `3:2`, `2:3`, `4:3`, `3:4`, `5:4`, `4:5`, `16:9`, `9:16`, `21:9`.",
			},
			values: ["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "21:9"],
			default: "1:1",
		},
		{
			wire: "resolution",
			kind: "enum",
			quote: {
				line: 101,
				quote:
					"Resolution tier. `1K`, `2K`, and `4K` are supported, and lowercase values are also accepted. This field determines the pricing tier for the standard tier.",
			},
			values: ["1K", "2K", "4K"],
			default: "1K",
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 107,
				quote: "Use `1` per request to generate one image.",
			},
			min: 1,
			max: 1,
			default: 1,
		},
		{
			wire: "background",
			kind: "enum",
			quote: {
				line: 111,
				quote:
					'Optional background setting. Set `"transparent"` to generate an image with a transparent background. Omit this field for normal image generation.',
			},
			values: ["transparent"],
			optional: true,
		},
		{
			wire: "output_format",
			kind: "enum",
			quote: {
				line: 117,
				quote:
					"Output format: `png`, `jpeg`, `webp`, `gif`, or `svg`. Set this field explicitly if you need a specific format. See the GIF and SVG sections for their extra parameters and restrictions.",
			},
			values: ["png", "jpeg", "webp"],
			preselect: "png",
		},
	],
	combinations: [],
	recorded: [
		{
			wire: "quality",
			quote: {
				line: 85,
				quote:
					"Always uses `high`. This field is optional; other string values such as `medium` are ignored and generation still uses `high`. Standard-tier pricing depends on `resolution`, not `quality`.",
			},
			reason: "pinned",
		},
	],
};
