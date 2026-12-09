import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Gemini Nano Banana 2.1 page, typed in full (G10a). Each quote is its line on the page. */
export const geminiNanoBanana21Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-2.1/generation",
	accessed: "2026-12-09",
	markdownSha256: "92f1317cd52498bf658c2698e1a8606a83946bd1f5afabd38cf5fe6a39869175",
	models: ["gemini-nano-banana-2.1"],
	status: {
		names: [],
		links: [
			{
				line: 225,
				quote:
					"The `id` in the submission response is the task ID. Use the [Image Task Status API](/docs/en/api-reference/tasks/image-status) to retrieve task status and final images. See [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks) for asynchronous notifications.",
			},
		],
	},
	edit: {
		max: 14,
		countQuote: {
			line: 70,
			quote:
				"Array of reference image URL strings for image-to-image generation or editing. Maximum 14 images (official spec recommends up to 10 objects and 4 characters/humans for high fidelity). Each URL must be publicly accessible. The reference image count is not the output image count.",
		},
		file: { maxBytes: 20000000 },
		fileQuote: {
			line: 72,
			quote: "Maximum 20 MB per image. Supported formats: .jpeg, .jpg, .png, .webp, .heic, .heif.",
		},
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 66,
		quote: 'The output count is fixed at the number `1`. Do not use the string `"1"`.',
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
				line: 46,
				quote: "Model input limit is 131,072 tokens.",
			},
			gap: {
				state: "unknown",
				reason: "prompt limit not documented",
				question: 10,
			},
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 50,
				quote: "Output image aspect ratio. Supported values:",
			},
			values: [
				"auto",
				"1:1",
				"3:2",
				"2:3",
				"3:4",
				"4:3",
				"4:5",
				"5:4",
				"9:16",
				"16:9",
				"21:9",
				"1:4",
				"4:1",
				"1:8",
				"8:1",
			],
			preselect: "auto",
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 66,
				quote: 'The output count is fixed at the number `1`. Do not use the string `"1"`.',
			},
			min: 1,
			max: 1,
			default: 1,
		},
		{
			wire: "metadata.resolution",
			kind: "enum",
			quote: {
				line: 89,
				quote:
					"Output image resolution. Supported values: `1K`, `2K`, `4K`. Default: `1K`. Use an uppercase `K`.",
			},
			values: ["1K", "2K", "4K"],
			default: "1K",
		},
	],
	combinations: [],
	recorded: [],
};
