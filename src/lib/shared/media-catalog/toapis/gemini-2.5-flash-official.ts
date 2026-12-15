import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Gemini 2.5 Flash Official page, typed in full (G10a). Each quote is its line on the page. */
export const gemini25FlashOfficialPage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-2.5-flash-official/generation",
	accessed: "2026-12-09",
	markdownSha256: "d45eb6eab3249276a07d6a6d694d88b5ab545dc10c1c195d4838851dc6452254",
	models: ["gemini-2.5-flash-image-official"],
	status: {
		names: [],
		links: [
			{
				line: 278,
				quote:
					"The `id` in the submission response is the task ID. Use the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) to query the status and final image.",
			},
		],
	},
	edit: {
		max: 3,
		countQuote: { line: 83, quote: "- Maximum 3 images" },
		file: { maxBytes: 20000000 },
		fileQuote: { line: 84, quote: "- Maximum file size per image: 20 MB" },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 71,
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
				quote: "The model input limit is 32,768 tokens.",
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
			values: ["1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
			preselect: "1:1",
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 71,
				quote: "Fixed at 1",
			},
			min: 1,
			max: 1,
			default: 1,
		},
		{
			wire: "metadata.temperature",
			kind: "number",
			optional: true,
			default: 1,
			quote: {
				line: 97,
				quote: "Range: `0.0` - `2.0`, default `1.0`",
			},
			min: 0,
			max: 2,
		},
		{
			wire: "metadata.topP",
			kind: "number",
			optional: true,
			default: 0.95,
			quote: {
				line: 103,
				quote: "Range: `0.0` - `1.0`, default `0.95`",
			},
			min: 0,
			max: 1,
		},
		{
			wire: "metadata.maxOutputTokens",
			kind: "integer",
			quote: {
				line: 109,
				quote: "Default `32768`",
			},
			min: 1,
			default: 32768,
			optional: true,
		},
		{
			wire: "metadata.personGeneration",
			kind: "enum",
			quote: {
				line: 113,
				quote: "Person generation control",
			},
			values: ["ALLOW_ALL", "ALLOW_ADULT", "ALLOW_NONE"],
			optional: true,
		},
		{
			wire: "metadata.imageOutputOptions",
			kind: "construct",
			quote: {
				line: 122,
				quote: "Image output format configuration",
			},
			gap: {
				state: "pending",
				reason: "uses nested object",
			},
		},
		{
			wire: "metadata.safetySettings",
			kind: "construct",
			quote: {
				line: 138,
				quote: "Safety settings array for content safety filtering",
			},
			gap: {
				state: "pending",
				reason: "uses nested object",
			},
		},
	],
	combinations: [],
	recorded: [],
};
