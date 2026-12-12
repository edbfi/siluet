import type { AdmittedPage, PageQuote } from "./descriptor";

/** Line 864 names the image status route and links its page. */
const statusLine: PageQuote = {
	line: 864,
	quote:
		"Use the `id` returned on submission with the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) (`GET /v1/images/generations/{task_id}`, also compatible with `GET /v1/tasks/{task_id}`) or [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks).",
};

/**
 * Text generation explicitly returns one image (283). For edits `n: 1` fixes the request,
 * not delivery: transparent outputs, cutouts, raster layers and perception maps can all
 * produce several ordered URLs without a separate selector (329, 356, 385, 440, 866).
 * Mask, upscale and SVG keep separate Phase 3 keys. Continuation stays an optional field.
 */
export const geminiNanoBanana3OfficialPage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3-official/generation",
	accessed: "2026-12-12",
	markdownSha256: "bbcfc6f6b51db49d842a40e67ecdaf6fa0f6a52dfc3c45312584225867d634cf",
	models: ["gemini-nano-banana-3-official"],
	status: {
		names: [
			{
				line: 510,
				quote:
					"2. **Query status and confirm continuation**: Poll `GET /v1/images/generations/{task_id}` until `status` is `completed` and verify that `result.continuation_available` is `true`:",
			},
			{
				line: 514,
				quote: "--url https://toapis.com/v1/images/generations/tsk_img_01EXAMPLEPARENTTASKID \\",
			},
			statusLine,
		],
		links: [statusLine],
	},
	origin: { line: 5, quote: "**API:** POST https://toapis.com/v1/images/generations" },
	oneOutput: { line: 283, quote: "to generate a single image." },
	count: 1,
	d4: { state: "open-absent" },
	saveBound: {
		mode: "pixels",
		maxPixels: 16_777_216,
		quote: {
			line: 261,
			quote: "| `1:1` | `1024x1024` | `2048x2048` | `4096x4096` | `8192x8192` |",
		},
	},
	edit: {
		hold: "ToAPIs can return several images even for one reference. Gallery cannot save that delivery yet.",
		max: 14,
		countQuote: { line: 117, quote: "Optional, `0-14` images" },
		file: { maxBytes: 20_000_000 },
		fileQuote: { line: 120, quote: "max `20 MB` per image; supports `JPEG`, `PNG`, and `WebP`." },
		followsAuto: {
			wire: "size",
			quote: {
				line: 96,
				quote: "- `auto` (default): Automatically matches the reference image or defaults to `1:1`",
			},
		},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: { line: 59, quote: "Model input context limit is `131,072` tokens." },
			gap: { state: "unknown", reason: "prompt limit not documented", question: 10 },
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 92,
				quote:
					'Allowed values: ["auto","1:1","1:4","4:1","1:8","8:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9"]',
			},
			values: [
				"auto",
				"1:1",
				"1:4",
				"4:1",
				"1:8",
				"8:1",
				"2:3",
				"3:2",
				"3:4",
				"4:3",
				"4:5",
				"5:4",
				"9:16",
				"16:9",
				"21:9",
			],
			default: "auto",
		},
		{
			wire: "quality",
			kind: "enum",
			quote: { line: 77, quote: 'Allowed values: ["1K","2K","4K","8K"]' },
			values: ["1K", "2K", "4K", "8K"],
			default: "2K",
			// Lines 259–268 put all listed 1K–4K cells under the standard Gallery limits.
			documented: { values: ["1K", "2K", "4K"], maxPixels: 16_777_216 },
			held: {
				values: ["8K"],
				slice: "G13d",
				reason: "G13d: ToAPIs' 8K dimensions exceed Gallery's 20 MP or 16,384 px edge limits",
			},
		},
		{
			wire: "background",
			kind: "enum",
			quote: { line: 103, quote: 'Allowed values: ["auto","transparent","opaque"]' },
			values: ["auto", "transparent", "opaque"],
			default: "auto",
		},
		{
			wire: "metadata.grounding",
			kind: "enum",
			quote: { line: 167, quote: 'Allowed values: ["none","web","image","web_image"]' },
			values: ["none", "web", "image", "web_image"],
			default: "none",
		},
		{
			wire: "metadata.personGeneration",
			kind: "enum",
			quote: { line: 240, quote: 'Allowed values: ["ALLOW_ALL","ALLOW_ADULT","ALLOW_NONE"]' },
			values: ["ALLOW_ALL", "ALLOW_ADULT", "ALLOW_NONE"],
			// Line 242 leaves applicability to regional or account policy.
			optional: true,
		},
		{
			wire: "metadata.systemInstruction",
			kind: "free-text",
			quote: { line: 197, quote: "**systemInstruction (string | object)**" },
			optional: true,
		},
		{
			wire: "metadata.safetySettings",
			kind: "construct",
			quote: { line: 204, quote: "**safetySettings (array)**" },
			gap: { state: "pending", reason: "uses nested object" },
		},
		{
			wire: "metadata.thinkingConfig",
			kind: "construct",
			quote: { line: 178, quote: "**thinkingConfig (object)**" },
			gap: { state: "pending", reason: "uses nested object" },
		},
		{
			wire: "metadata.imageOutputOptions",
			kind: "construct",
			quote: { line: 222, quote: "**imageOutputOptions (object)**" },
			gap: { state: "pending", reason: "uses nested object" },
		},
		{
			wire: "previous_task_id",
			kind: "construct",
			quote: {
				line: 143,
				quote: "Optional completed parent task ID for multi-turn conversational image editing.",
			},
			gap: {
				state: "pending",
				reason: "Phase 3: multi-turn continuation requires a completed parent task",
			},
		},
	],
	combinations: [],
	recorded: [
		{
			wire: "client_business_id",
			reason: "business identifier",
			quote: {
				line: 151,
				quote:
					"Optional client-side business identifier (such as an order ID) that can be used directly to query task status.",
			},
		},
		{
			wire: "webhook",
			reason: "callback",
			quote: {
				line: 155,
				quote: "Optional task completion webhook URL (also accepts `callback_url`)",
			},
		},
		...["resolution", "image_size", "metadata.imageSize"].map((wire) => ({
			wire,
			reason: "alias" as const,
			quote: {
				line: 86,
				quote:
					"Non-conflicting legacy aliases (`resolution`, `image_size`, or `metadata.imageSize`) are normalized automatically",
			},
		})),
	],
};
