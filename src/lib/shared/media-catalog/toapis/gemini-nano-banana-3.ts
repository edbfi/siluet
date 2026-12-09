import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' Gemini Nano Banana 3 page, typed only as far as its key verdict needs.
 * The page links the status route (line 281) and fixes `n` at `1` (line 66), but no descriptor
 * types its fields yet and the owner has not admitted the ID, so its keys stay pending.
 */
export const geminiNanoBanana3Page: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3/generation",
	accessed: "2026-12-09",
	markdownSha256: "668efcd169d0a707e624b3acb3bbe3ee25187402c06cf778c1da4132066000aa",
	models: ["gemini-nano-banana-3"],
	status: {
		names: [],
		links: [
			{
				line: 281,
				quote:
					'The `id` in the submission response is the task ID. Poll the [Image Task Status API](/docs/en/api-reference/tasks/image-status) to retrieve the task status and final image URLs. Read the output image URLs once `status` is `completed`; note that a status query can return HTTP `200` even when the task itself has `status: "failed"`, so always rely on the JSON `status` field. See [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks) for asynchronous callbacks.',
			},
		],
	},
	verdicts: {
		"text-to-image": {
			state: "pending",
			reason:
				"request: no descriptor types the page's fields, and the owner has not admitted the ID",
		},
	},
};
