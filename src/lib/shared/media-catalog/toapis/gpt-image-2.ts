import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' gpt-image-2 page, typed only as far as its key verdict needs (G10a T2).
 * It neither names nor links the image status route, so its text-to-image key stays unknown with question 2 (S:587).
 */
export const gptImage2Page: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2/generation",
	accessed: "2026-12-09",
	markdownSha256: "c8a907c4d4e47d5f630951b35d2845ed5d870e5ad1ab1a020d8c9cbcdf2b1bf9",
	models: ["gpt-image-2"],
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
