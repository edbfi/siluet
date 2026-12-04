import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' gpt-image-2 VIP page, typed only as far as its key verdict needs (G10a T2).
 * It neither names nor links the image status route, so its text-to-image key stays unknown with question 2 (S:587).
 */
export const gptImage2VipPage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2-vip/generation",
	accessed: "2026-12-04",
	markdownSha256: "107eeff9e0a627bb5b3844f11f26572f73f363c716dfd6d9d47739d445a98ab7",
	models: ["gpt-image-2-vip"],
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
