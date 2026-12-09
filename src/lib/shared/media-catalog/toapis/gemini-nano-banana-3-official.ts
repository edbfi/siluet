import type { PageQuote, ToapisPage } from "./descriptor";

/** Line 458 names the image status route and links its page. */
const statusLine: PageQuote = {
	line: 458,
	quote:
		"Use the `id` returned on submission with the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) (`GET /v1/images/generations/{task_id}`, also compatible with `GET /v1/tasks/{task_id}`) or [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks).",
};

/**
 * Stub descriptor of ToAPIs' Gemini Nano Banana 3 Official page, typed only as far as its key
 * verdict needs. The page names the status route (line 458) and fixes `n` at `1` outside upscaling
 * (line 131), but no descriptor types its request, so its keys stay pending. Its request line still
 * names `toapis.com`, which the docs index replaced with `api.toapis.com` on 2026-12-09. Siluet's
 * adapters still post to `toapis.com`, so the host is a recorded ledger gap, not a blocker.
 */
export const geminiNanoBanana3OfficialPage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3-official/generation",
	accessed: "2026-12-09",
	markdownSha256: "63109a2735dcdd5ef9bfe1f34cbe1e0ad4f6077cea07d917383e15521a340173",
	models: ["gemini-nano-banana-3-official"],
	status: {
		names: [statusLine],
		links: [statusLine],
	},
	verdicts: {
		"text-to-image": {
			state: "pending",
			reason:
				"request: no descriptor types the page's fields, and the owner has not admitted the ID; the page's `POST https://toapis.com/v1/images/generations` (line 5) predates the docs index's `api.toapis.com`, which Siluet records as a ledger gap",
		},
	},
};
