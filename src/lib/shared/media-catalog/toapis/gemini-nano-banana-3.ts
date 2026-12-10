import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' Gemini Nano Banana 3 page, typed only as far as its key verdict needs.
 * The page links the status route (line 313) and fixes `n` at `1` (line 66), but no descriptor
 * types its fields yet and the owner has not admitted the ID, so its keys stay pending. Since
 * 2026-12-10 it also documents `background` (`auto`, `transparent` or `opaque`, lines 91–103).
 */
export const geminiNanoBanana3Page: ToapisPage = {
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
	verdicts: {
		"text-to-image": {
			state: "pending",
			reason:
				"request: no descriptor types the page's fields, and the owner has not admitted the ID",
		},
	},
};
