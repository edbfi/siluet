import type { KeyVerdict, ToapisPage } from "../../../shared/media-catalog/toapis/descriptor";

// https://docs.poyo.ai/api-manual/video-series/seedance-1-5-pro.md, read 2026-12-09 at the
// 31c3c39 re-pin: catalog 31c3c39 and the docs index no longer list the ID, and its model page
// (https://poyo.ai/models/seedance-1-5-pro/llms.txt) answers 404.
const seedance15: KeyVerdict = {
	state: "unsupported",
	reason: "Poyo.ai retired seedance-1.5-pro, and its catalog no longer lists it",
	line: 11,
	quote: "**Seedance 1.5 Pro was retired on December 7, 2026.**",
	observedOn: "2026-12-09",
};

/**
 * Poyo.ai docs pages whose IDs Poyo.ai retired: each records its documented keys as provider
 * unsupported, quoting the page's Markdown at the digest `catalog:drift` watches. A stored job
 * for such a key still replays, recovers and saves from its contract.
 */
export const retiredPoyoVideoPages: readonly ToapisPage[] = [
	{
		url: "https://docs.poyo.ai/api-manual/video-series/seedance-1-5-pro",
		accessed: "2026-12-09",
		markdownSha256: "51a130b7497c18ca2bdfd19e1125262d15628b9a0541eba0600d756545cc079d",
		models: ["seedance-1.5-pro"],
		status: { names: [], links: [] },
		verdicts: {
			"text-to-video": seedance15,
			"first-frame-to-video": seedance15,
			"first-and-last-frame-to-video": seedance15,
		},
	},
];
