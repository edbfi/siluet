import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' gpt-image-2 Official page, typed only as far as its key verdict needs (G10a T2).
 * It neither names nor links the image status route, so its text-to-image key stays unknown with question 2 (S:587).
 */
export const gptImage2OfficialPage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2/official",
	accessed: "2026-12-09",
	markdownSha256: "72d5b62552fb5305f4b8c0aab73c4b9c35adb15c0548c200b30019c948f73d93",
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
