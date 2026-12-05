import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' gpt-image-2 page, typed only as far as its key verdict needs (G10a T2).
 * It neither names nor links the image status route, so its text-to-image key stays unknown with question 2 (S:587).
 */
export const gptImage2Page: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2/generation",
	accessed: "2026-12-04",
	markdownSha256: "ffee0704287b559d351c3c0940d57e9cdc91a026bd6866157a0881c65f7a8f12",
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
