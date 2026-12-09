import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' Kling Image 4.0 Long page, typed only as far as its key verdict needs (G10a T2).
 * Its key stays pending until the page states what the verdict needs.
 */
export const klingImage40LongPage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/kling-image-4.0-long/generation",
	accessed: "2026-12-09",
	markdownSha256: "871e686da38f5d5f8292254a9623f107c27239f32ba3099bb1f911bc58bfb0fc",
	models: ["kling-image-4.0-long"],
	status: {
		names: [{ line: 100, quote: 'curl "https://api.toapis.com/v1/images/generations/TASK_ID" \\' }],
		links: [
			{
				line: 97,
				quote:
					"Use the returned `id` and the same API key to [query the image task](/docs/en/api-reference/tasks/image-status). Keep polling while the status is `queued` or `in_progress`. On `completed`, read the image URL from `result.data[0].url`. On `failed`, check `error`.",
			},
		],
	},
	verdicts: {
		"text-to-webpage-image": {
			state: "unknown",
			question: "documented output bound",
			reason: "output size not documented; `n` is fixed at `1` (line 59)",
		},
	},
};
