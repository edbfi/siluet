import type { AdmittedPage, PageQuote } from "./descriptor";

/** Line 475 names the image status route and links its page. */
const statusLine: PageQuote = {
	line: 475,
	quote:
		"Use the `id` returned on submission with the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) (`GET /v1/images/generations/{task_id}`, also compatible with `GET /v1/tasks/{task_id}`) or [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks).",
};

/**
 * G10a/G10b cover the first mode in the page's table (line 23). Mask, upscale and SVG keep
 * their Phase 3 keys. Standard output uses result.data[].url (line 477); the two SVG items in
 * line 478 belong to the separate task. No business ID is sent on the G10 image route.
 * The origin line still names toapis.com, the host the image adapter uses.
 */
export const geminiNanoBanana3OfficialPage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3-official/generation",
	accessed: "2026-12-10",
	markdownSha256: "44c44d574b9ece676455fb5e620d6e2406aa433f3e86a0fc57a27c72c4efd5bb",
	models: ["gemini-nano-banana-3-official"],
	status: {
		names: [statusLine],
		links: [statusLine],
	},
	origin: { line: 5, quote: "**API:** POST https://toapis.com/v1/images/generations" },
	oneOutput: {
		line: 133,
		quote:
			'- Standard generation / editing / layered SVG (`task: "svg_layering"`): Fixed at `1` (other values return `400`)',
	},
	count: 1,
	d4: { state: "open-absent" },
	saveBound: {
		mode: "pixels",
		maxPixels: 16_777_216,
		quote: {
			line: 256,
			quote: "| `1:1` | `1024x1024` | `2048x2048` | `4096x4096` | `8192x8192` |",
		},
	},
	edit: {
		max: 14,
		countQuote: { line: 112, quote: "Optional, `0-14` images" },
		file: { maxBytes: 20_000_000 },
		fileQuote: { line: 115, quote: "max `20 MB` per image; supports `JPEG`, `PNG`, and `WebP`." },
		followsAuto: {
			wire: "size",
			quote: {
				line: 91,
				quote: "- `auto` (default): Automatically matches the reference image or defaults to `1:1`",
			},
		},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: { line: 54, quote: "Model input context limit is `131,072` tokens." },
			gap: { state: "unknown", reason: "prompt limit not documented", question: 10 },
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 87,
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
			quote: { line: 72, quote: 'Allowed values: ["1K","2K","4K","8K"]' },
			values: ["1K", "2K", "4K", "8K"],
			default: "2K",
			// Lines 254–263 put all listed 1K–4K cells under the standard Gallery limits.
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
			quote: { line: 98, quote: 'Allowed values: ["auto","transparent","opaque"]' },
			values: ["auto", "transparent", "opaque"],
			default: "auto",
		},
		{
			wire: "metadata.grounding",
			kind: "enum",
			quote: { line: 162, quote: 'Allowed values: ["none","web","image","web_image"]' },
			values: ["none", "web", "image", "web_image"],
			default: "none",
		},
		{
			wire: "metadata.personGeneration",
			kind: "enum",
			quote: { line: 235, quote: 'Allowed values: ["ALLOW_ALL","ALLOW_ADULT","ALLOW_NONE"]' },
			values: ["ALLOW_ALL", "ALLOW_ADULT", "ALLOW_NONE"],
			// Line 237 leaves eligibility to account or regional policy.
			gap: {
				state: "unknown",
				reason: "ToAPIs does not document which accounts or regions accept these settings",
				question: 11,
			},
		},
		{
			wire: "metadata.systemInstruction",
			kind: "free-text",
			quote: { line: 192, quote: "**systemInstruction (string | object)**" },
			gap: { state: "unknown", reason: "free text: question 6", question: 6 },
		},
		{
			wire: "metadata.safetySettings",
			kind: "construct",
			quote: { line: 199, quote: "**safetySettings (array)**" },
			gap: { state: "pending", reason: "uses nested object" },
		},
		{
			wire: "metadata.thinkingConfig",
			kind: "construct",
			quote: { line: 173, quote: "**thinkingConfig (object)**" },
			gap: { state: "pending", reason: "uses nested object" },
		},
		{
			wire: "metadata.imageOutputOptions",
			kind: "construct",
			quote: { line: 217, quote: "**imageOutputOptions (object)**" },
			gap: { state: "pending", reason: "uses nested object" },
		},
		{
			wire: "previous_task_id",
			kind: "construct",
			quote: {
				line: 138,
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
				line: 146,
				quote:
					"Optional client-side business identifier (such as an order ID) that can be used directly to query task status.",
			},
		},
		{
			wire: "webhook",
			reason: "callback",
			quote: {
				line: 150,
				quote: "Optional task completion webhook URL (also accepts `callback_url`)",
			},
		},
		...["resolution", "image_size", "metadata.imageSize"].map((wire) => ({
			wire,
			reason: "alias" as const,
			quote: {
				line: 81,
				quote:
					"Non-conflicting legacy aliases (`resolution`, `image_size`, or `metadata.imageSize`) are normalized automatically",
			},
		})),
	],
};
