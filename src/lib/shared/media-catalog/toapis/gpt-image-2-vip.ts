import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' gpt-image-2 VIP page, typed only as far as its key verdict needs (G10a T2).
 * It neither names nor links the image status route, so its text-to-image key stays unknown with question 2 (S:587).
 */
export const gptImage2VipPage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2-vip/generation",
	accessed: "2026-12-09",
	markdownSha256: "f43c7c6647b4cd169eeafd05846ac27fe1cbf9d44b9c5db51fcc6b13250f568b",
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
