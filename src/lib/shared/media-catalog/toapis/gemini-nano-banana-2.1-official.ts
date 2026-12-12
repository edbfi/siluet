import type { AdmittedPage } from "./descriptor";

/**
 * ToAPIs' Gemini Nano Banana 2.1 Official page, typed in full (G10a). Each quote is its line on the page.
 * Reviewed 2026-12-09: every cited line stands apart from the API host. The grounding price
 * moved off this page to the model guide (`server/providers/toapis/grounding-evidence.ts`).
 */
export const geminiNanoBanana21OfficialPage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-2.1-official/generation",
	accessed: "2026-12-09",
	markdownSha256: "0c3ea44e12d130484c9970d174178580fc6354153af44f074d663b47a3b0657f",
	models: ["gemini-nano-banana-2.1-official"],
	status: {
		names: [],
		links: [
			{
				line: 356,
				quote:
					"The `id` in the submission response is the task ID. Use the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) to retrieve the status and final images.",
			},
		],
	},
	edit: {
		max: 14,
		countQuote: {
			line: 92,
			quote:
				"- Maximum 14 reference images (input count does not equal output count; official spec recommends up to 10 objects and 4 characters/humans for high fidelity)",
		},
		file: { maxBytes: 20000000 },
		fileQuote: { line: 93, quote: "- Maximum file size per image: 20 MB" },
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 80,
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
				line: 58,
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
				line: 62,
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
				"9:21",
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
				line: 80,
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
				line: 113,
				quote: "Options: `1K`, `2K`, `4K`, default `1K`",
			},
			values: ["1K", "2K", "4K"],
			default: "1K",
		},
		{
			wire: "metadata.grounding",
			kind: "enum",
			quote: {
				line: 119,
				quote:
					"Google Search grounding. When enabled, the model searches Google before generating, and the result may include cited sources in the returned `grounding_metadata`.",
			},
			values: ["none", "web", "image", "web_image"],
			default: "none",
		},
		{
			wire: "metadata.systemInstruction",
			kind: "free-text",
			quote: {
				line: 133,
				quote:
					'- Accepts a non-empty plain string or a Gemini text-only object `{"parts": [{"text": "..."}]}`',
			},
			optional: true,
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
		{
			wire: "metadata.maxOutputTokens",
			kind: "integer",
			quote: {
				line: 164,
				quote: "Default `32768`",
			},
			min: 1,
			default: 32768,
			optional: true,
		},
		{
			wire: "metadata.imageOutputOptions",
			kind: "construct",
			quote: {
				line: 168,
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
				line: 184,
				quote:
					"Thinking mode configuration. When enabled, the model reasons before generating images, improving results for complex scenes",
			},
			gap: {
				state: "pending",
				reason: "uses nested object",
			},
		},
		{
			wire: "metadata.personGeneration",
			kind: "enum",
			quote: {
				line: 202,
				quote:
					"Person generation control (may not be supported in all regions or configurations and may return `400`)",
			},
			values: ["ALLOW_ALL", "ALLOW_ADULT", "ALLOW_NONE"],
			optional: true,
		},
		{
			wire: "previous_task_id",
			kind: "construct",
			gap: {
				state: "pending",
				reason: "Phase 3: multi-turn continuation requires a completed parent task",
			},
			quote: {
				line: 98,
				quote:
					"Optional parent task ID from a completed `gemini-nano-banana-2.1-official` task for multi-turn image editing.",
			},
		},
	],
	combinations: [],
	recorded: [],
};
