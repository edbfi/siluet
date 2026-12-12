import type { KeyVerdict, ToapisPage } from "../../../shared/media-catalog/toapis/descriptor";

// https://docs.poyo.ai/api-manual/video-series/seedance-1-5-pro.md, read 2026-12-09 at the
// 31c3c39 re-pin: catalog 31c3c39 and the docs index no longer list the ID, and its model page
// (https://poyo.ai/models/seedance-1-5-pro/llms.txt) answers 404. The manual was re-read on 2026-12-11.
const seedance15: KeyVerdict = {
	state: "unsupported",
	reason: "Poyo.ai retired seedance-1.5-pro, and its catalog no longer lists it",
	line: 19,
	quote: "**Seedance 1.5 Pro was retired on December 7, 2026.**",
	observedOn: "2026-12-11",
};

// https://docs.poyo.ai/api-manual/video-series/veo-3-1.md, read 2026-12-10: the page and its
// OpenAPI spec now document `veo3.1-lite` alone, and the model page lists only that ID. Catalog
// 31c3c39 still listed both retired IDs; c7d4ccd, published later that day, lists neither.
// The manual was re-read on 2026-12-11.
const veo31: KeyVerdict = {
	state: "unsupported",
	reason:
		"Poyo.ai retired veo3.1-fast and veo3.1-quality, and its catalog and docs no longer list them",
	line: 19,
	quote:
		"`veo3.1-fast` and `veo3.1-quality` were retired on December 10, 2026. Requests using those model IDs return a `Model not found` error and are not charged.",
	observedOn: "2026-12-11",
};

/**
 * Poyo.ai docs pages whose IDs Poyo.ai retired: each records its documented keys as provider
 * unsupported, quoting the page's Markdown at the digest `catalog:drift` watches. A retired ID's
 * derived row never queues, even while the pinned catalog still lists it. A stored job for such a
 * key still replays, recovers and saves from its contract.
 */
export const retiredPoyoVideoPages: readonly ToapisPage[] = [
	{
		url: "https://docs.poyo.ai/api-manual/video-series/seedance-1-5-pro",
		accessed: "2026-12-11",
		markdownSha256: "fc23dae7dcda01958469c5b3887f944b077ec210b82554989e413c8c00d81e95",
		models: ["seedance-1.5-pro"],
		status: { names: [], links: [] },
		verdicts: {
			"text-to-video": seedance15,
			"first-frame-to-video": seedance15,
			"first-and-last-frame-to-video": seedance15,
		},
	},
	{
		url: "https://docs.poyo.ai/api-manual/video-series/veo-3-1",
		accessed: "2026-12-11",
		markdownSha256: "00defe0980940848b9872d11584f9eba09b9585389da90f5400d9d0417abdb94",
		models: ["veo3.1-fast", "veo3.1-quality"],
		status: { names: [], links: [] },
		verdicts: {
			"text-to-video": veo31,
			"first-frame-to-video": veo31,
			"first-and-last-frame-to-video": veo31,
			"reference-to-video": veo31,
		},
	},
];
