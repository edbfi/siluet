import type { AdmittedPage } from "./descriptor";

/**
 * G10a/G10b use the one-image JSON route (acknowledgement lines 482–498,
 * completed results via the linked image status guide). Both ordinary operations omit task (line 61)
 * and bill actual deliveries with no reference surcharge (lines 795–797). Background applies to both
 * operations. 8K needs a larger Gallery profile. JPEG and PNG are the qualified local formats.
 */
export const geminiNanoBanana3Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3/generation",
	accessed: "2026-12-12",
	markdownSha256: "d63bcd6200269a7cd2e43aba6601deea9c440ed09f41190bcf501bb7365ee74f",
	models: ["gemini-nano-banana-3"],
	status: {
		names: [],
		links: [
			{
				line: 785,
				quote:
					'The `id` in the submission response is the task ID. Poll the [Image Task Status API](/docs/en/api-reference/tasks/image-status) to retrieve the task status and final image URLs. Read the output image URLs from `result.data` once `status` is `completed`; note that a status query can return HTTP `200` even when the task itself has `status: "failed"`, so always rely on the JSON `status` field. See [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks) for asynchronous callbacks.',
			},
		],
	},
	origin: { line: 5, quote: "**API:** POST https://api.toapis.com/v1/images/generations" },
	oneOutput: {
		line: 90,
		quote:
			'Standard generation, reference image editing, `task: "layer"`, and `task: "svg_layering"`: Fixed at `1`; passing any other value returns `400`',
	},
	count: 1,
	d4: { state: "open-absent" },
	saveBound: { mode: "tier", statement: "gallery" },
	edit: {
		max: 14,
		countQuote: { line: 121, quote: "Optional, `0-14` images" },
		file: { maxBytes: 20_000_000 },
		fileQuote: {
			line: 125,
			quote: "Maximum `20 MB` per image; supported formats: `.jpeg`, `.jpg`, `.png`, `.webp`.",
		},
		followsAuto: {
			wire: "size",
			// The edit example sends auto with image_urls. The page leaves the matched ratio unspecified.
			quote: { line: 294, quote: '"size": "auto",' },
		},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 51,
				quote: "Required; must be non-empty after trimming leading and trailing whitespace",
			},
			gap: { state: "unknown", reason: "prompt limit not documented", question: 10 },
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 72,
				quote:
					'Allowed values: ["auto","1:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","21:9","1:4","4:1","1:8","8:1"]',
			},
			values: [
				"auto",
				"1:1",
				"2:3",
				"3:2",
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
			default: "1:1",
		},
		{
			wire: "metadata.resolution",
			kind: "enum",
			quote: { line: 156, quote: 'Allowed values: ["1K","2K","4K","8K"]' },
			values: ["1K", "2K", "4K", "8K"],
			default: "1K",
			held: {
				values: ["8K"],
				slice: "G13d",
				reason: "G13d: 8K is held because only the standard 20 MP Gallery profile is qualified",
			},
		},
		{
			wire: "background",
			kind: "enum",
			quote: { line: 136, quote: 'Allowed values: ["auto","transparent","opaque"]' },
			values: ["auto", "transparent", "opaque"],
			default: "auto",
		},
		{
			wire: "output_format",
			kind: "enum",
			quote: { line: 107, quote: 'Allowed values: ["png","jpeg","jpg","svg"]' },
			// Line 112 normalizes jpg to jpeg. SVG needs the separate svg_layering task.
			values: ["png", "jpeg"],
			preselect: "png",
		},
		{
			wire: "metadata.grounding",
			kind: "enum",
			quote: { line: 173, quote: 'Allowed values: ["none","web","image","web_image"]' },
			values: ["none", "web", "image", "web_image"],
			default: "none",
			gap: { state: "pending", reason: "grounding needs D1 estimate and consent coverage" },
		},
		{
			wire: "metadata.thinkingConfig",
			kind: "construct",
			quote: { line: 184, quote: "**thinkingConfig (object)**" },
			gap: { state: "pending", reason: "uses nested object" },
		},
		{
			wire: "metadata.media_resolution",
			editOnly: true,
			kind: "enum",
			quote: { line: 205, quote: 'Allowed values: ["low","medium","high","ultra_high"]' },
			values: ["low", "medium", "high", "ultra_high"],
			gap: { state: "pending", reason: "reference analysis fidelity needs edit qualification" },
		},
	],
	combinations: [
		{
			when: { background: "transparent" },
			refuses: { output_format: ["jpeg"] },
			quote: {
				line: 229,
				quote:
					'`output_format: "jpeg"` / `"jpg"` cannot be combined with `background: "transparent"` or `task: "layer"` (returns `400`).',
			},
		},
	],
	recorded: [
		{
			wire: "response_format",
			reason: "fixed",
			quote: { line: 103, quote: "Only `url` is supported." },
		},
		{
			wire: "aspect_ratio",
			reason: "alias",
			quote: { line: 82, quote: "Compatible with top-level `aspect_ratio`." },
		},
		{
			wire: "resolution",
			reason: "alias",
			quote: {
				line: 167,
				quote: "Non-conflicting top-level `resolution` and `image_size` are also accepted",
			},
		},
		{
			wire: "image_size",
			reason: "alias",
			quote: {
				line: 167,
				quote: "Non-conflicting top-level `resolution` and `image_size` are also accepted",
			},
		},
	],
};
