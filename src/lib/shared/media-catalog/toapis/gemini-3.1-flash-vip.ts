import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' Gemini 3.1 Flash VIP page, typed only as far as its key verdict needs (G10a T2).
 * ToAPIs retired the ID, so its keys are provider-unsupported with that notice as evidence (G10a D13).
 */
export const gemini31FlashVipPage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-3.1-flash-vip/generation",
	accessed: "2026-12-04",
	markdownSha256: "5bb03bd59a515199525efefb552d81fc2fc5c8b5223a5afb959ab5b9f82c576b",
	models: ["gemini-3.1-flash-image-preview-vip"],
	status: {
		names: [],
		links: [
			{
				line: 121,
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
				"**Deprecation Notice:** `gemini-3.1-flash-image-preview-vip` has been retired from the active model catalog. Please migrate to [Official](/docs/en/api-reference/images/gemini-3.1-flash-official/generation) (`gemini-3.1-flash-image-official`, token billing with native controls and Search grounding) or [Standard](/docs/en/api-reference/images/gemini-3.1-flash/generation) (`gemini-3.1-flash-image-preview`).",
			observedOn: "2026-12-04",
		},
		"reference-image-edit": {
			state: "unsupported",
			reason: "provider-unsupported: ToAPIs retired the ID",
			line: 13,
			quote:
				"**Deprecation Notice:** `gemini-3.1-flash-image-preview-vip` has been retired from the active model catalog. Please migrate to [Official](/docs/en/api-reference/images/gemini-3.1-flash-official/generation) (`gemini-3.1-flash-image-official`, token billing with native controls and Search grounding) or [Standard](/docs/en/api-reference/images/gemini-3.1-flash/generation) (`gemini-3.1-flash-image-preview`).",
			observedOn: "2026-12-04",
		},
	},
};
