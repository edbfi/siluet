import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Gemini 3 Pro Image page, typed in full (G10a). Each quote is its line on the page. */
export const gemini3ProImagePage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-3-pro-image/generation",
	accessed: "2026-12-09",
	markdownSha256: "86c5dfb4acfb23f226045b7586ba4459183d793fa38244257ae86ebfa4c97057",
	models: ["gemini-3-pro-image-preview"],
	status: {
		names: [],
		links: [
			{
				line: 295,
				quote:
					"The `id` in the submission response is the task ID. Use the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) to retrieve the status and final images.",
			},
		],
	},
	edit: {
		max: 14,
		countQuote: {
			line: 103,
			quote:
				"- Up to 14 reference images (input count does not equal output count; official spec recommends up to 6 objects and 5 humans for high fidelity)",
		},
		file: { maxBytes: 20000000 },
		fileQuote: { line: 104, quote: "- Single image must not exceed 20 MB" },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 63,
		quote: "Fixed at 1",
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
				quote:
					"The model input limit is 65,536 tokens; the platform does not impose an additional 1,000-character limit.",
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
				line: 55,
				quote: "- Ratios: `1:1`, `2:3`, `3:2`, `3:4`, `4:3`, `4:5`, `5:4`, `9:16`, `16:9`, `21:9`",
			},
			values: ["1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
			preselect: "1:1",
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 63,
				quote: "Fixed at 1",
			},
			min: 1,
			max: 1,
			default: 1,
		},
		{
			wire: "metadata.resolution",
			kind: "enum",
			quote: {
				line: 79,
				quote: "Supported values:",
			},
			values: ["1K", "2K", "4K"],
			default: "2K",
		},
		{
			wire: "metadata.orientation",
			kind: "enum",
			quote: {
				line: 86,
				quote: "Image orientation",
			},
			values: ["landscape", "portrait"],
			gap: {
				state: "unknown",
				reason: "how orientation and a ratio size combine is undocumented",
				question: 11,
			},
		},
	],
	combinations: [],
	recorded: [],
};
