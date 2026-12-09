import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' GPT-4o page, typed only as far as its key verdict needs (G10a T2).
 * It neither names nor links the image status route, so its text-to-image key stays unknown with question 2 (S:587).
 */
export const gpt4oPage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gpt-4o/generation",
	accessed: "2026-12-09",
	markdownSha256: "ec3fef138809bba4070d3c0ece054eb5e56a8a4edc361d6ff7ade80bf3b7a919",
	models: ["gpt-4o-image"],
	status: {
		names: [],
		links: [],
	},
	verdicts: {
		"text-to-image": {
			state: "unknown",
			question: 2,
			reason: "the page neither names nor links the image status route",
		},
	},
};
