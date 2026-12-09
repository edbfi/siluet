import type { KeyVerdict, ToapisPage } from "../../../shared/media-catalog/toapis/descriptor";

// https://docs.toapis.com/docs/en/api-reference/videos/sora2/generation (G11a admission review)
const retired: KeyVerdict = {
	state: "unsupported",
	reason: "ToAPIs retired legacy sora-2-vvip, and its public catalog does not list it",
	line: 11,
	quote: "legacy `sora-2-vvip` is retired",
	observedOn: "2026-12-08",
};

/**
 * Video pages whose IDs ToAPIs retired: each records its documented keys as provider
 * unsupported, quoting the page at the digest the G11a inventory pins and `catalog:drift` watches.
 */
export const retiredVideoPages: readonly ToapisPage[] = [
	{
		url: "https://docs.toapis.com/docs/en/api-reference/videos/sora2/generation",
		accessed: "2026-12-09",
		markdownSha256: "4e26a334e3a2e50a06a443666ce350b9259f6a8d72d8c16e8d076d16c66138bb",
		models: ["sora-2-vvip"],
		status: { names: [], links: [] },
		verdicts: {
			"text-to-video": retired,
			"first-frame-to-video": retired,
			"character-reference-to-video": retired,
		},
	},
];
