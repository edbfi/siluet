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
		accessed: "2026-12-08",
		markdownSha256: "039d49b2cbaa8e5d4777e59a4c0eeb13b8a02fe6d8cd8733679b190d763e2a36",
		models: ["sora-2-vvip"],
		status: { names: [], links: [] },
		verdicts: {
			"text-to-video": retired,
			"first-frame-to-video": retired,
			"character-reference-to-video": retired,
		},
	},
];
