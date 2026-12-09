import type { AdmittedPage } from "./descriptor";

/**
 * ToAPIs' Gemini 3.1 Flash page, typed in full (G10a). Each quote is its line on the page.
 * Reviewed 2026-12-09: every cited line stands apart from the API host. The grounding price
 * left this page, and no public source states it for this ID
 * (`server/providers/toapis/grounding-evidence.ts`).
 */
export const gemini31FlashPage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-3.1-flash/generation",
	accessed: "2026-12-09",
	markdownSha256: "2e4fa2bc388b84d2b87e582b207c7e5b165ad2c089923b8a0e497f0ddbde54f9",
	models: ["gemini-3.1-flash-image-preview"],
	status: {
		names: [],
		links: [
			{
				line: 329,
				quote:
					"The `id` in the submission response is the task ID. Use the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) to retrieve the status and final images.",
			},
		],
	},
	edit: {
		max: 14,
		countQuote: {
			line: 90,
			quote:
				"- Maximum 14 reference images (input count does not equal output count; official spec recommends up to 10 objects and 4 characters/humans for high fidelity)",
		},
		file: { maxBytes: 20000000 },
		fileQuote: { line: 91, quote: "- Single image must not exceed 20 MB" },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 75,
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
				line: 51,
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
				line: 55,
				quote: "Image aspect ratio",
			},
			values: [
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
			preselect: "1:1",
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 75,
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
				line: 104,
				quote: "Output image resolution",
			},
			values: ["1K", "2K", "4K"],
			default: "1K",
		},
		{
			wire: "metadata.grounding",
			kind: "enum",
			quote: {
				line: 117,
				quote:
					"Google Search grounding. When enabled, the model searches Google before generating, and `grounding_metadata` in the result may include cited sources. Do not pass deprecated `google_search` or `google_image_search` boolean fields.",
			},
			values: ["none", "web", "image", "web_image"],
			default: "none",
		},
	],
	combinations: [],
	recorded: [],
};
