import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' gpt-image-2 Official page, typed only as far as its key verdict needs (G10a T2).
 * It neither names nor links the image status route, so its text-to-image key stays unknown with question 2 (S:587).
 */
export const gptImage2OfficialPage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2/official",
	accessed: "2026-12-04",
	markdownSha256: "4f279094ce47ea198b9d07e4d6686d548c62c33b6e61c82028478a42e5170084",
	models: ["gpt-image-2-official"],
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
