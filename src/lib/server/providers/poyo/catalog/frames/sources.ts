import type { FrameEvidence, StatedSource } from "./evidence";

/** Alibaba Cloud's Wan 3.0 pages, which render a per-request trace ID, so are watched by quote. */
export const alibabaWan3 = (page: "guide" | "api-reference", quote: string): StatedSource => ({
	url: `https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-${page}`,
	accessedAt: "2026-12-08",
	quote,
});
/**
 * Alibaba Cloud names one model for every Wan 3.0 mode, and for each frame mode says `adaptive`
 * matches the first frame's aspect ratio. Poyo.ai's `wan3.0-*` IDs carry the same names.
 */
export const wan3Models =
	"wan3.0-video / wan3.0-video-prime are All-in-One models that cover all of the following task types without switching model names.";

// On 2026-12-19, eight of eleven records across nine model sections were unchanged.
// Runway clarified keyframe shape for three Seedance models and added sizes for 2.5.
export const runway = (quote: string): StatedSource => ({
	url: "https://docs.dev.runwayml.com/api.md",
	accessedAt: "2026-12-19",
	quote,
	sha256: "e25cd1daca0ce4962136f4b292e1a607a0ebdc5bdca0387f9670aa57161cd74a",
});

/** A Poyo.ai docs page re-read 2026-12-11 at its digest. */
const manual = (slug: string) => ({
	url: `https://docs.poyo.ai/api-manual/video-series/${slug}.md`,
	accessedAt: "2026-12-11",
});

export const poyoDocsPage = (slug: string, sha256: string, quote: string): StatedSource => ({
	...manual(slug),
	quote,
	sha256,
});

export const ratioPage = (slug: string, sha256: string, quote: string): FrameEvidence => ({
	kind: "page",
	...manual(slug),
	sha256,
	quote,
});

/**
 * BytePlus ModelArk, ByteDance's own platform, renders each page's text as fragments of an embedded
 * document beside a per-request log ID, so its pages are watched by quote, each quote one fragment,
 * and by the mode and ratio sections of their embedded Markdown (`catalog:drift`).
 */
export const byteplusPage = (slug: string, quote: string): StatedSource => ({
	url: `https://docs.byteplus.com/en/docs/modelark/${slug}`,
	accessedAt: "2026-12-19",
	quote,
});

/** Poyo.ai's own statement of Kling O3 4K's tier, with no frame. */
export const klingO34K = poyoDocsPage(
	"kling-o3-4k",
	"e759c3aee8fc1964812d5814fdbea387abeec00f984f19ae329394a579d31dc9",
	"Native 4K resolution output",
);
