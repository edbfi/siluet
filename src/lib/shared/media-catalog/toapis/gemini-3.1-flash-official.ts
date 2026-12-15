import type { AdmittedPage } from "./descriptor";

/**
 * ToAPIs' Gemini 3.1 Flash Official page, typed in full (G10a). Each quote is its line on the page.
 * Reviewed 2026-12-09: every cited line stands apart from the API host. The grounding price
 * moved off this page to the model guide (`server/providers/toapis/grounding-evidence.ts`).
 */
export const gemini31FlashOfficialPage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-3.1-flash-official/generation",
	accessed: "2026-12-09",
	markdownSha256: "6de977fb52a139f8413f60f2a7365569a934edbffb8590c4670990129cc8f10e",
	models: ["gemini-3.1-flash-image-official"],
	status: {
		names: [],
		links: [
			{
				line: 339,
				quote:
					"The `id` in the submission response is the task ID. Use the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) to retrieve the status and final images.",
			},
		],
	},
	edit: {
		max: 14,
		countQuote: {
			line: 86,
			quote:
				"- Maximum 14 reference images (input count does not equal output count; official spec recommends up to 10 objects and 4 characters/humans for high fidelity)",
		},
		file: { maxBytes: 20000000 },
		fileQuote: { line: 87, quote: "- Maximum file size per image: 20 MB" },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 74,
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
				line: 53,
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
				line: 57,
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
				line: 74,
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
				line: 100,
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
				line: 106,
				quote: "Range: `0.0` - `1.0`, default `0.95`",
			},
			min: 0,
			max: 1,
		},
		{
			wire: "metadata.maxOutputTokens",
			kind: "integer",
			quote: {
				line: 112,
				quote: "Default `32768`",
			},
			min: 1,
			default: 32768,
			optional: true,
		},
		{
			wire: "metadata.resolution",
			kind: "enum",
			quote: {
				line: 118,
				quote: "Options: `512` (~512px / 0.5K tier), `1K`, `2K`, `4K`, default `1K`",
			},
			values: ["512", "1K", "2K", "4K"],
			default: "1K",
		},
		{
			wire: "metadata.grounding",
			kind: "enum",
			quote: {
				line: 124,
				quote:
					"Google Search grounding. When enabled, the model searches Google before generating; the result may include cited sources in `grounding_metadata`.",
			},
			values: ["none", "web", "image", "web_image"],
			default: "none",
		},
		{
			wire: "metadata.personGeneration",
			kind: "enum",
			quote: {
				line: 136,
				quote: "Person generation control",
			},
			values: ["ALLOW_ALL", "ALLOW_ADULT", "ALLOW_NONE"],
			optional: true,
		},
		{
			wire: "metadata.imageOutputOptions",
			kind: "construct",
			quote: {
				line: 145,
				quote: "Image output format configuration",
			},
			gap: {
				state: "pending",
				reason: "uses nested object",
			},
		},
		{
			wire: "metadata.thinkingConfig",
			kind: "construct",
			quote: {
				line: 161,
				quote:
					"Thinking mode configuration. When enabled, the model reasons before generating images, improving results for complex scenes",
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
				line: 181,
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
