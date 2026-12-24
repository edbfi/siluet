import { seedanceHevcFramePage } from "../../seedance-hevc-evidence";

// Poyo.ai documentation and the vendor guides that bound its video frames.
const pageHosts = new Set([
	"docs.poyo.ai",
	"kling.ai",
	"docs.dev.runwayml.com",
	"docs.byteplus.com",
	"docs.grok.com",
	"docs.modelstudio.console.alibabacloud.com",
	"www.alibabacloud.com",
	// AI/ML API, a host whose page sizes Hailuo 02 (owner decisions, 2026-12-10).
	"docs.aimlapi.com",
	// Google's Veo 3.1 and text-to-video pages, which state MP4 for the Poyo.ai Veo 3.1 Official
	// IDs' family and for Gemini Omni, which Poyo.ai names as Omni Flash's model.
	"docs.cloud.google.com",
]);
/** The paths a `poyo.ai` page may have: one model's agent-readable page, or its rendered page. */
const modelPage = /^\/models\/[a-z0-9][a-z0-9-]*\/llms\.txt$/;
const renderedModelPage = /^\/models\/[a-z0-9][a-z0-9-]*$/;

// These hosts are reviewed for individual publications only.
const exactPages = new Set([
	"https://docs.leonardo.ai/v1.0/docs/hailuo-23.md",
	"https://dev.runwayml.com/learn/kling-o3-api.md",
	"https://kie.ai/kling/v2-1",
	"https://docs.bfl.ml/flux_3/flux3_video.md",
	"https://docs.bfl.ml/api-reference/utility/generate-a-video-with-flux-3.md",
	"https://docs.bfl.ml/flux_3_1/flux31_video_overview.md",
	"https://docs.bfl.ml/api-reference/utility/generate-a-video-with-flux-3-1.md",
	seedanceHevcFramePage.url,
]);

/** The pathname under a Poyo.ai or vendor host, after the common URL checks. */
export function poyoPagePath({ host, href, pathname }: URL) {
	if (pageHosts.has(host) || exactPages.has(href)) return pathname;
	if (host !== "poyo.ai") return;
	if (modelPage.test(pathname)) return pathname;
	// A rendered model page sits beside its slug's folder, which holds the slug's llms.txt.
	if (renderedModelPage.test(pathname)) return `${pathname}.html`;
}

// fal.ai answers one endpoint per query string, so only these exact URLs are read.
const falImage = "https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/kling-image/";
const falSchemas = new Set(
	["o1", "o3/image-to-image", "o3/text-to-image"].map((endpoint) => falImage + endpoint),
);

/** The mirror path of a reviewed host schema, whose URL needs its query. */
export const poyoSchemaPath = (url: string) =>
	falSchemas.has(url) ? `pages/fal.ai/kling-image/${url.slice(falImage.length)}.json` : undefined;
