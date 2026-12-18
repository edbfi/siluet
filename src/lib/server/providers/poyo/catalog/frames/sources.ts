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

// Runway serves these models under their own names. On 2026-12-18 all
// 11 framing records still matched their nine model sections. Changes to
// Seedance duration, draft and container prose do not supply Poyo.ai terms.
export const runway = (quote: string): StatedSource => ({
	url: "https://docs.dev.runwayml.com/api.md",
	accessedAt: "2026-12-18",
	quote,
	sha256: "ee8ac115f6efddd07af35093c741e752faaa6aa2e892806de465b53f353a0a3a",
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
	accessedAt: "2026-12-18",
	quote,
});

/** Poyo.ai's own statement of Kling O3 4K's tier, with no frame. */
export const klingO34K = poyoDocsPage(
	"kling-o3-4k",
	"e759c3aee8fc1964812d5814fdbea387abeec00f984f19ae329394a579d31dc9",
	"Native 4K resolution output",
);
