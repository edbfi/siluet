import type { AdmittedPage } from "./descriptor";

/**
 * G10a/G10b use the one-image JSON route (acknowledgement lines 332–346,
 * completed results via the linked image status guide). Both ordinary operations omit task (line 60)
 * and bill one delivered image with no reference surcharge (lines 569–571). Background applies to both
 * operations. 8K has no documented dimensions. JPEG and PNG are the qualified local formats.
 */
export const geminiNanoBanana3Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3/generation",
	accessed: "2026-12-11",
	markdownSha256: "bec2d518684c01fb9f67d252be7e9a83d2151d81ae2aeebd9d82e3d12c22f735",
	models: ["gemini-nano-banana-3"],
	status: {
		names: [],
		links: [
			{
				line: 561,
				quote:
					'The `id` in the submission response is the task ID. Poll the [Image Task Status API](/docs/en/api-reference/tasks/image-status) to retrieve the task status and final image URLs. Read the output image URLs from `result.data` once `status` is `completed`; note that a status query can return HTTP `200` even when the task itself has `status: "failed"`, so always rely on the JSON `status` field. See [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks) for asynchronous callbacks.',
			},
		],
	},
	origin: { line: 5, quote: "**API:** POST https://api.toapis.com/v1/images/generations" },
	oneOutput: {
		line: 86,
		quote:
			'Output image count parameter per request, fixed at the integer `1` (do not pass the string `"1"`). Passing a value greater than `1` or any other value returns `400`.',
	},
	count: 1,
	d4: { state: "open-absent" },
	saveBound: { mode: "tier", statement: "gallery" },
	edit: {
		max: 14,
		countQuote: { line: 104, quote: "Optional, `0-14` images" },
		file: { maxBytes: 20_000_000 },
		fileQuote: {
			line: 107,
			quote: "Maximum `20 MB` per image; supported formats: `.jpeg`, `.jpg`, `.png`, `.webp`.",
		},
		followsAuto: {
			wire: "size",
			// The edit example sends auto with image_urls. The page leaves the matched ratio unspecified.
			quote: { line: 226, quote: '"size": "auto",' },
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
				line: 70,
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
			quote: { line: 138, quote: 'Allowed values: ["1K","2K","4K","8K"]' },
			values: ["1K", "2K", "4K", "8K"],
			default: "1K",
			held: { values: ["8K"], slice: "G13d", reason: "G13d: ToAPIs documents no 8K output size" },
		},
		{
			wire: "background",
			kind: "enum",
			quote: { line: 118, quote: 'Allowed values: ["auto","transparent","opaque"]' },
			values: ["auto", "transparent", "opaque"],
			default: "auto",
		},
	],
	combinations: [],
	recorded: [
		{
			wire: "response_format",
			reason: "fixed",
			quote: { line: 98, quote: "Only `url` is supported." },
		},
		{
			wire: "aspect_ratio",
			reason: "alias",
			quote: { line: 80, quote: "Compatible with top-level `aspect_ratio`." },
		},
		{
			wire: "resolution",
			reason: "alias",
			quote: {
				line: 149,
				quote: "Non-conflicting top-level `resolution` and `image_size` are also accepted",
			},
		},
		{
			wire: "image_size",
			reason: "alias",
			quote: {
				line: 149,
				quote: "Non-conflicting top-level `resolution` and `image_size` are also accepted",
			},
		},
	],
};
