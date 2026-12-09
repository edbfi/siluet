import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Gemini 2.5 Flash page, typed in full (G10a). Each quote is its line on the page. */
export const gemini25FlashPage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-2.5-flash/generation",
	accessed: "2026-12-09",
	markdownSha256: "815159bb06500248008e8e2c5f80372f1ac67095ba150dd427fbb14b2884994e",
	models: ["gemini-2.5-flash-image-preview"],
	status: {
		names: [],
		links: [
			{
				line: 277,
				quote:
					"The `id` in the submission response is the task ID. Use the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) to query the status and final image.",
			},
		],
	},
	edit: {
		max: 3,
		countQuote: {
			line: 83,
			quote: "- Maximum 3 reference images (input count does not equal output count)",
		},
		file: { maxBytes: 20000000 },
		fileQuote: { line: 84, quote: "- Single image must not exceed 20 MB" },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 68,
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
					"The model input limit is 32,768 tokens; the platform does not impose an additional 1,000-character limit.",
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
				line: 52,
				quote: "Image aspect ratio (accepts aspect ratio strings only, not pixel dimensions)",
			},
			values: ["1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
			preselect: "1:1",
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 68,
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
				line: 100,
				quote: "- `1K`: 1K resolution (default, only supported option)",
			},
			values: ["1K"],
			default: "1K",
		},
		{
			wire: "metadata.orientation",
			kind: "enum",
			quote: {
				line: 104,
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
