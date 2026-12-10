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

// https://docs.poyo.ai/api-manual/video-series/veo-3-1.md, read 2026-12-10: the page and its
// OpenAPI spec now document `veo3.1-lite` alone, and the model page lists only that ID. Catalog
// 31c3c39 still listed both retired IDs; c7d4ccd, published later that day, lists neither.
const veo31: KeyVerdict = {
	state: "unsupported",
	reason:
		"Poyo.ai retired veo3.1-fast and veo3.1-quality, and its catalog and docs no longer list them",
	line: 11,
	quote:
		"`veo3.1-fast` and `veo3.1-quality` were retired on December 10, 2026. Requests using those model IDs return a `Model not found` error and are not charged.",
	observedOn: "2026-12-10",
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
	{
		url: "https://docs.poyo.ai/api-manual/video-series/veo-3-1",
		accessed: "2026-12-10",
		markdownSha256: "0a1ae036c63d2b181338c69d2fc7e5f9bb929bcd9dbeebf8890b722982564064",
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
