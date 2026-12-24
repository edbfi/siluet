import { frameBounds } from "../../../../src/lib/server/providers/poyo/catalog/frames/bounds";
import { explicitRatios } from "../../../../src/lib/server/providers/poyo/catalog/frames/explicit-ratios";
import { flux3Api } from "../../../../src/lib/server/providers/poyo/catalog/frames/flux3-text";
import { inputFollowing } from "../../../../src/lib/server/providers/poyo/catalog/frames/input-following";
import { statedFrames } from "../../../../src/lib/server/providers/poyo/catalog/frames/stated-frames";
import { happyWanMaker } from "../../../../src/lib/server/providers/poyo/catalog/video/happywan";
import { veoPairPage } from "../../../../src/lib/server/providers/poyo/catalog/video/schemas";
import { vertexVeo31 } from "../../../../src/lib/server/providers/poyo/example-containers";
import { wanGuidanceMaker } from "../../../../src/lib/server/providers/poyo/wan-guidance";
import type { Quoted, WatchedPage } from "../../drift/sources";
import happyWan from "../../sources/poyo-happywan.json";
import { veoParameters } from "./veo";

/**
 * Watch the sections used as frame evidence. BytePlus' pricing page repeats the
 * Seedance 1.0 Pro rows under Seedance 1.0 Pro Fast, so they are read only under the 1.0 Pro
 * heading of the Markdown page. Each tier's frames must be exactly those quoted,
 * so a frame appended to a list is drift as much as one removed or changed.
 */
// Whitespace is folded. Include the start of the next paragraph so "pro Fast"
// and other longer headings cannot supply the evidence for Pro.
const seedanceProSection = {
	from: "#### Seedance\\-1.0\\-pro To get more estimated prices,",
	to: "####",
};

const quotedPages: Readonly<Record<string, Pick<Quoted, "section" | "lists" | "sections">>> = {
	[happyWanMaker.api]: { sections: happyWan.api.sections },
	[happyWanMaker.guide]: { sections: happyWan.guide.sections },
	[veoPairPage]: veoParameters,
	"https://docs.byteplus.com/docs/en/modelark/model-pricing.md": {
		section: seedanceProSection,
		// The distinct sizes do not reveal a change to just one duration. Read both
		// examples for every ratio together (BytePlus Markdown, 2026-12-21, 297–304).
		sections: [
			{
				within: seedanceProSection,
				from: "|1080p |",
				to: "####",
				sha256: "5a77372252060588e736ae45ebb5f09102491344b6e7d2619c1a0dbc7d77437d",
			},
		],
		lists: [
			{ from: "|720p |", to: "|1080p |", separator: "×" },
			{ from: "|1080p |", to: "####", separator: "×" },
		],
	},
	"https://www.alibabacloud.com/help/en/model-studio/legacy-wan-text-to-video-api-reference": {
		section: { from: "size string (Optional)", to: "duration integer" },
		lists: [
			{ from: "720P tier:", to: "1080P tier:", separator: "*" },
			{ from: "1080P tier:", to: "duration integer", separator: "*" },
		],
		sections: [
			{
				from: "size string (Optional)",
				to: "duration integer",
				// Re-read 2026-12-11. English punctuation changed; all ten Wan 2.6 pairs and the
				// model's 720p and 1080p text-only scope agree with the prior reading.
				sha256: "fbd5604eafd3251c2ec96c685dd56fdc551176704de4b2aeda14333d826ed85e",
			},
		],
	},
	// Wan 3.0's mode table, its frame mode's settings, its reference mode's settings and whole
	// reference-image subsection and its output section on the guide, and its mode rules and ratio
	// parameter on the API reference, read 2026-12-10: a mode's added restriction is drift even
	// where every quote still stands. The frame mode's section ends at its examples table. The
	// reference subsection keeps the examples table except its two translated prompt cells. Its SDK and
	// curl samples and its SDK tabs' minimum-version notes are omitted, so a translated prompt, as on
	// 2026-12-10, or an SDK version bump is not drift; any other table or note in it still counts.
	// Row and cell boundaries keep additions inside the examples table visible.
	"https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-guide": {
		sections: [
			{
				from: "Model Capabilities",
				to: "Prompt Tips",
				sha256: wanGuidanceMaker.capabilities,
			},
			{
				from: "I2V (First Frame / First and Last Frames)",
				to: "Capability Input prompt Input first or last frame",
				sha256: "5b06daa69eb0f8f4d677a2791872dca037a1fedf12504f964fa2d553a918ad36",
			},
			{
				from: "All-Modality Reference-to-Video",
				to: "2. Reference file or web page",
				wanExamples: true,
				tableCells: true,
				sha256: wanGuidanceMaker.guidance,
			},
			{
				from: "Input media",
				to: "Billing and rate limits",
				sha256: wanGuidanceMaker.media,
			},
		],
	},
	// BytePlus' Seedance guide and API reference, read 2026-12-22 in their embedded Markdown, which no
	// per-request log ID enters: the capability table, the resolution and ratio section and the
	// reference-input limits on the guide, and the task-type, resolution and ratio parameters and the
	// image roles on the API reference. A restriction beside a quote, such as reference mode limited
	// to one tier, is drift even where every quote still stands.
	"https://docs.byteplus.com/en/docs/modelark/video-generation-tutorial": {
		sections: [
			{
				from: "## Model capabilities",
				to: "## Basic usage",
				// The split tables retain the six fixed ratios and bit depths at each reviewed tier.
				// The 2.5 table also lists adaptive, already covered by the ratio section below.
				// Rechecked 2026-12-22. BytePlus added the 2.6 Flash column and removed the 2.0 rate limits.
				sha256: "282f126a0230c43a4a658758cbe0906ea108f23cd6c34c675cd72f0b777abbc8",
			},
			{
				from: "#### Resolution and aspect ratio",
				to: "#### Video duration",
				sha256: "b7bfe5107d37d37054eabe982042522a08c4db51c781e0a4ef1a21addaaf38d3",
			},
			{
				from: "### Omni reference input",
				to: "### Retention period",
				sha256: "2965cf2805cfc6c24094117cd0ba89361ed667f8f3edcc4680bc1f383cbc099a",
			},
		],
	},
	"https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api": {
		sections: [
			{
				from: "**omni_reference_task_type",
				to: "**duration** `integer`",
				sha256: "09b5d1a01e462bac8c2542320bb89ab83e0a4d343e9e38ad9b9cf1df11481ef8",
			},
			{
				from: "**role** `string` | Role",
				to: "Video `object`",
				sha256: "369dbdf67c175c954ebd7aaa31e461e4024a3283a71770421cb86e0c7633d2d8",
			},
		],
	},
	"https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-api-reference": {
		sections: [
			{
				from: "Wan3.0 is an All-in-One",
				to: "Prerequisites",
				sha256: wanGuidanceMaker.intent,
			},
			{
				from: "media array (Conditionally required)",
				to: "url string (Required)",
				sha256: wanGuidanceMaker.roles,
			},
			{
				from: "resolution string (Optional)",
				to: "duration integer (Optional)",
				sha256: wanGuidanceMaker.resolution,
			},
			{
				from: "Reference-based Video Generation Pass in",
				to: "curl --location",
				sha256: wanGuidanceMaker.example,
			},
			{
				// G8e: output H.264 MP4 and the maker’s usage.duration with reference video.
				from: "video_url string The URL of the generated video.",
				to: "request_id string",
				sha256: wanGuidanceMaker.result,
			},
		],
	},
};

/**
 * The vendor and Poyo.ai pages behind each frame bound, each stated frame with a digest and each
 * vendor quote on `auto` or an image mode's ratio, one per URL without its fragment: at that
 * digest, or, where no source has one, by every quote.
 */
export function frameSourcePages(watched: readonly WatchedPage[] = []): WatchedPage[] {
	const pages = new Map<string, { sha256?: string; quotes: string[]; models: Set<string> }>();
	const sources = [
		...frameBounds.flatMap(({ model, sources }) => sources.map((source) => ({ model, source }))),
		// The offline FLUX 3 Auto candidate shares G14c’s existing watch for the maker’s grid.
		{ model: "flux-3/text-to-video", source: flux3Api },
		// A vendor's words that `auto` follows the starting frame (decisions, "Vendor frame evidence").
		...inputFollowing.flatMap(({ model, autoSources = [] }) =>
			autoSources.map((source) => ({ model, source })),
		),
		// A vendor's words that tie an image mode's ratio to its output.
		...explicitRatios.flatMap(({ model, source }) =>
			source.kind === "vendor" ? source.sources.map((page) => ({ model, source: page })) : [],
		),
		...statedFrames.flatMap(({ models, sources }) =>
			sources.flatMap((source) =>
				"url" in source && source.sha256 ? models.map((model) => ({ model, source })) : [],
			),
		),
	];
	for (const { model, source } of sources) {
		const url = source.url.split("#")[0];
		// The per-ID Veo checks in evidenceSourcePages include Fast's reference quotes.
		if (url === vertexVeo31.url) continue;
		// The Seedance extension watch already binds the entire BytePlus grid.
		const existing = watched.find((page) => page.url === url && page.sha256);
		if (existing && source.sha256) {
			if (existing.sha256 !== source.sha256)
				throw new Error(`Frame evidence for ${url} disagrees with its existing watch.`);
			continue;
		}
		const page = pages.get(url) ?? { quotes: [], models: new Set<string>() };
		if (source.sha256 !== undefined) {
			if (page.sha256 !== undefined && page.sha256 !== source.sha256)
				throw new Error(`Frame sources record ${url} at two digests.`);
			page.sha256 = source.sha256;
		} else page.quotes.push(...source.quote.split("\n"));
		page.models.add(model);
		pages.set(url, page);
	}
	return [...pages].map(([url, { sha256, quotes, models }]): WatchedPage => {
		const note = `frames: ${[...models].join(", ")}`;
		if (sha256 !== undefined) return { kind: "frame-source", url, sha256, note };
		return {
			kind: "frame-source",
			url,
			note,
			quoted: { quotes: [...new Set(quotes)], ...quotedPages[url] },
		};
	});
}
