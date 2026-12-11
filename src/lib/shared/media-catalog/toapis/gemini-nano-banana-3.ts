import type { AdmittedPage } from "./descriptor";

/**
 * G10a/G10b use the one-image JSON route (acknowledgement lines 142–152,
 * completed results via the linked image status guide). The new background field applies to both
 * operations. 8K has no documented dimensions. JPEG and PNG are the qualified local formats.
 */
export const geminiNanoBanana3Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3/generation",
	accessed: "2026-12-10",
	markdownSha256: "237c82b31673c630744a3c28b5113d773e9fec76d6bf5e8b5e4bf390cb8f3a5b",
	models: ["gemini-nano-banana-3"],
	status: {
		names: [],
		links: [
			{
				line: 313,
				quote:
					'The `id` in the submission response is the task ID. Poll the [Image Task Status API](/docs/en/api-reference/tasks/image-status) to retrieve the task status and final image URLs. Read the output image URLs once `status` is `completed`; note that a status query can return HTTP `200` even when the task itself has `status: "failed"`, so always rely on the JSON `status` field. See [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks) for asynchronous callbacks.',
			},
		],
	},
	origin: { line: 5, quote: "**API:** POST https://api.toapis.com/v1/images/generations" },
	oneOutput: {
		line: 66,
		quote:
			'Number of output images per request, fixed at the integer `1` (do not pass the string `"1"`). Passing a value greater than `1` or any other value returns `400`.',
	},
	count: 1,
	d4: { state: "open-absent" },
	saveBound: { mode: "tier", statement: "gallery" },
	edit: {
		max: 14,
		countQuote: { line: 82, quote: "Supports `0-14` images." },
		file: { maxBytes: 20_000_000 },
		fileQuote: {
			line: 84,
			quote: "Maximum `20 MB` per image; supported formats: `.jpeg`, `.jpg`, `.png`, `.webp`.",
		},
		followsAuto: {
			wire: "size",
			// The edit example sends auto with image_urls. The page leaves the matched ratio unspecified.
			quote: { line: 214, quote: '"size": "auto",' },
		},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 44,
				quote: "Must be non-empty after trimming leading and trailing whitespace.",
			},
			gap: { state: "unknown", reason: "prompt limit not documented", question: 10 },
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 50,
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
			quote: { line: 115, quote: 'Allowed values: ["1K","2K","4K","8K"]' },
			values: ["1K", "2K", "4K", "8K"],
			default: "1K",
			held: { values: ["8K"], slice: "G13d", reason: "G13d: ToAPIs documents no 8K output size" },
		},
		{
			wire: "background",
			kind: "enum",
			quote: { line: 95, quote: 'Allowed values: ["auto","transparent","opaque"]' },
			values: ["auto", "transparent", "opaque"],
			default: "auto",
		},
	],
	combinations: [],
	recorded: [
		{
			wire: "response_format",
			reason: "fixed",
			quote: { line: 78, quote: "Only `url` is supported." },
		},
		{
			wire: "aspect_ratio",
			reason: "alias",
			quote: { line: 60, quote: "Compatible with top-level `aspect_ratio`." },
		},
		{
			wire: "resolution",
			reason: "alias",
			quote: {
				line: 126,
				quote: "Non-conflicting top-level `resolution` and `image_size` are also accepted",
			},
		},
		{
			wire: "image_size",
			reason: "alias",
			quote: {
				line: 126,
				quote: "Non-conflicting top-level `resolution` and `image_size` are also accepted",
			},
		},
	],
};
