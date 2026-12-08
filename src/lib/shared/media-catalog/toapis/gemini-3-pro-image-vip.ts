import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' Gemini 3 Pro Image VIP page, typed only as far as its key verdict needs (G10a T2).
 * ToAPIs retired the ID, so its keys are provider-unsupported with that notice as evidence (G10a D13).
 */
export const gemini3ProImageVipPage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-3-pro-image-vip/generation",
	accessed: "2026-12-04",
	markdownSha256: "82e5ad4359239f391177768f0e8406fd6228306e840d933850d47785d8549d4f",
	models: ["gemini-3-pro-image-preview-vip"],
	status: {
		names: [],
		links: [
			{
				line: 119,
				quote:
					"The `id` in the submit response is the task ID. Use the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) to get the status and the final image.",
			},
		],
	},
	verdicts: {
		"text-to-image": {
			state: "unsupported",
			reason: "provider-unsupported: ToAPIs retired the ID",
			line: 13,
			quote:
				"**Deprecation Notice:** `gemini-3-pro-image-preview-vip` has been retired from the active model catalog. Please migrate to [Official](/docs/en/api-reference/images/gemini-3-pro-image-official/generation) (`gemini-3-pro-image-official`, token billing with native controls and Search grounding) or [Standard](/docs/en/api-reference/images/gemini-3-pro-image/generation) (`gemini-3-pro-image-preview`).",
			observedOn: "2026-12-04",
		},
		"reference-image-edit": {
			state: "unsupported",
			reason: "provider-unsupported: ToAPIs retired the ID",
			line: 13,
			quote:
				"**Deprecation Notice:** `gemini-3-pro-image-preview-vip` has been retired from the active model catalog. Please migrate to [Official](/docs/en/api-reference/images/gemini-3-pro-image-official/generation) (`gemini-3-pro-image-official`, token billing with native controls and Search grounding) or [Standard](/docs/en/api-reference/images/gemini-3-pro-image/generation) (`gemini-3-pro-image-preview`).",
			observedOn: "2026-12-04",
		},
	},
};
