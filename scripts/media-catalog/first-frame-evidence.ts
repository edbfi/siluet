// Reviewed on 2026-12-10 for C1. Provider pages identify the Poyo.ai operations. Vendor pages
// cover only the maker/host modes listed here. In particular Flash's tier list supplies no Fast
// binding, the ToAPIs measurement supplies no Poyo.ai ceiling, and BytePlus's generic default
// supplies no first-frame default for Seedance 1.0 Pro.
import {
	firstFrameFramingFor,
	firstFrameOperation,
	firstFrameShape,
} from "../../src/lib/server/providers/poyo/catalog/frames/first-frame";
import { hailuoHost } from "../../src/lib/server/providers/poyo/catalog/video/hailuo";
import {
	kling21Input,
	kling21Manual,
	kling21Page,
} from "../../src/lib/server/providers/poyo/catalog/video/kling21";
import {
	klingTurboHost,
	klingTurboManual,
	klingTurboPage,
} from "../../src/lib/server/providers/poyo/catalog/video/kling30-turbo";
import { kling45Manual } from "../../src/lib/server/providers/poyo/catalog/video/kling45";
import {
	kling4Schemas,
	kling45Schemas,
	klingO3,
} from "../../src/lib/server/providers/poyo/catalog/video/schemas";
import { kling21Start, kling21StartTier } from "../../src/lib/shared/video-studio/kling21";
import { klingO3Start, klingO3StartTier } from "../../src/lib/shared/video-studio/kling30-pair";
import {
	klingTurboStart,
	klingTurboStartTier,
} from "../../src/lib/shared/video-studio/kling30-turbo";
import { hailuo23Model, isPoyoHailuoStart } from "../../src/lib/shared/video-studio/poyo-hailuo";
import type { DerivedRow } from "./derive";
import { excludedOn, narrowedDomain } from "./domains";
import type { QuotedSection, WatchedPage } from "./drift/sources";
import { hailuoInput, hailuoPage } from "./providers/poyo/hailuo";
import { klingTurboInput } from "./providers/poyo/kling-start";
import pages from "./sources/first-frame-pages.json";
import {
	klingAPI,
	klingFrames,
	klingGuide,
	klingManual,
	klingModel,
} from "./sources/poyo-kling4.json";

type EvidencePage = {
	readonly url: string;
	readonly sha256?: string;
	readonly sections?: readonly QuotedSection[];
	readonly visibleHtml?: boolean;
	readonly quotes?: readonly string[];
};

const kling45FrameQuotes = [
	"In **image-to-video** mode",
	"the output follows the starting frame's aspect ratio.",
	"`[start_frame]` or `[start_frame, end_frame]`",
];

export function firstFrameQuoteProblem(url: string, text: string) {
	if (url === hailuoHost.url && hailuoHost.quotes.some((quote) => !text.includes(quote)))
		return "Hailuo 2.3 frame quote missing";
	if (url === kling45Manual.url && kling45FrameQuotes.some((quote) => !text.includes(quote)))
		return "Kling 4.5 Preview frame quote missing";
	const standard = [kling21Page, kling21Manual].find((page) => page.url === url);
	if (standard?.quotes.some((quote) => !text.includes(quote)))
		return "Kling 2.1 frame quote missing";
	const guide = [klingTurboPage, klingTurboHost, klingTurboManual].find((page) => page.url === url);
	if (guide?.quotes.some((quote) => !text.includes(quote)))
		return "Kling 3.0 Turbo frame quote missing";
}

const reviewedPages: Readonly<Record<string, EvidencePage>> = {
	...pages,
	hailuoPage,
	hailuoHost,
	kling21Page,
	kling21Manual,
	klingTurboPage,
	klingTurboManual,
	klingTurboHost,
	kling45Manual: { ...kling45Manual, quotes: kling45FrameQuotes },
	klingFrames,
	klingModel,
	klingManual,
	klingAPI,
	klingGuide,
};

type FrameEvidence = {
	readonly model: string;
	readonly operation?: "first-and-last-frame-to-video";
	readonly pairQuote?: string;
	readonly catalog: string;
	readonly rest?: string;
	readonly tiers: readonly string[];
	readonly support: readonly string[];
	readonly pages: readonly string[];
	/** Model or mode name and its following statement in the same watched section. */
	readonly framing?: readonly [page: string, model: string, rule: string];
};

const kling4Frame = {
	model: "kling-4.0",
	...kling4Schemas,
	tiers: ["720p", "1080p", "4k"],
	support: ["720p"],
	pages: ["klingModel", "klingManual", "klingAPI", "klingGuide", "klingFrames"],
	framing: [
		"klingGuide",
		"/image-to-video/kling-4.0",
		"The output video uses the same aspect ratio as the first input image.",
	],
} as const;
// Poyo.ai's manual defines both frame modes. The rendered FAQ binds separately at Queue.
const kling45Frame = {
	model: "kling-4.5-preview",
	...kling45Schemas,
	tiers: ["480p", "1080p"],
	support: ["480p"],
	pages: ["kling45Manual"],
	framing: [
		"kling45Manual",
		"In **image-to-video** mode",
		"the output follows the starting frame's aspect ratio.",
	],
} as const;
export const firstFrameEvidence: readonly FrameEvidence[] = [
	{
		model: hailuo23Model,
		catalog: hailuoInput,
		tiers: ["768p", "1080p"],
		support: ["768p"],
		pages: ["hailuoPage", "hailuoHost"],
		framing: [
			"hailuoHost",
			"`hailuo-2_3` or `hailuo-2_3-fast`",
			"### Image-to-Video\n\nThe output video follows the aspect ratio of the input image used as the start frame.",
		],
	},
	{
		// Shared Poyo.ai and Runway API pins bind both O3 frame modes in kling30-pair.ts.
		model: klingO3Start.model,
		catalog: klingO3,
		tiers: ["720p"],
		support: ["720p"],
		pages: ["klingO3Guide"],
		framing: ["klingO3Guide", "Kling O3 Standard", "The clip takes the first frame's shape."],
	},
	{
		model: kling21Start.model,
		catalog: kling21Input,
		tiers: ["720p"],
		support: ["720p"],
		pages: ["kling21Page", "kling21Manual", "kling21Host"],
		framing: ["kling21Host", "kling/v2-1-standard", "Follows the start image"],
	},
	{
		model: klingTurboStart.model,
		catalog: klingTurboInput,
		tiers: ["720p"],
		support: ["720p"],
		pages: ["klingTurboPage", "klingTurboManual", "klingTurboHost"],
		framing: [
			"klingTurboHost",
			"Video generation model name, fixed as `kling-3.0-turbo`.",
			"image-to-video, which follows the first frame",
		],
	},
	kling45Frame,
	{
		...kling45Frame,
		operation: "first-and-last-frame-to-video",
		pairQuote: "`[start_frame]` or `[start_frame, end_frame]`",
	},
	kling4Frame,
	{
		...kling4Frame,
		operation: "first-and-last-frame-to-video",
		pairQuote: "**Last frame**: last_frame",
	},
	{
		model: "grok-imagine-video-1.5",
		catalog: "2ce8f7e1cae03236586697aab234a4bf2a7d3af28a71afe4d07a9f4a8a1b0748",
		tiers: ["480p", "720p", "1080p"],
		support: ["480p", "720p"],
		pages: ["grok", "grokManual", "grokPricing", "xaiModels", "xaiFraming"],
		framing: ["xaiModels", "grok-imagine-video-1.5", "Automatic: matches the input image"],
	},
	{
		model: "happy-horse",
		catalog: "b6d466e548eaafbec500c17b2738bb26ed913feec0afc91282fa03d3afc65c00",
		rest: "5e4ec9bee817c62f3eb50c812edadcf85ceab937e7f9b19976de126a24613c54",
		tiers: ["720p", "1080p"],
		support: ["720p"],
		pages: ["happy", "happyFraming"],
		framing: ["happyFraming", "happyhorse-1.0-i2v", "approximately consistent"],
	},
	{
		model: "happy-horse-1.1",
		catalog: "997dc360e2a13661ec4cfd9810b28465e96ab91cf2d60104f5782256009151f1",
		tiers: ["720p", "1080p"],
		support: ["720p"],
		pages: ["happy11", "happyFraming"],
		framing: ["happyFraming", "happyhorse-1.1-i2v", "approximately consistent"],
	},
	{
		model: "wan2.2-image-to-video-fast",
		catalog: "13d16ba7382db9d4603114dbd8baee79f17c163c51524005a36472ae63e231f8",
		tiers: ["480p", "720p"],
		support: [],
		pages: ["wan22", "wanFraming"],
	},
	{
		model: "wan2.5-image-to-video",
		catalog: "3c6704bce70ddaf49efcfe80751f7f458039003eebfbe571ae8e40ffedd89736",
		tiers: ["480p", "720p", "1080p"],
		support: ["480p", "720p"],
		pages: ["wan25", "wan25Variant", "wanFraming"],
		framing: [
			"wanFraming",
			"wan2.5-i2v-preview",
			"consistent with the aspect ratio of the input image",
		],
	},
	{
		model: "wan2.6-image-to-video",
		catalog: "41083bcfaca4aca4ee5f3bf539ba70708ffadecc236288458f26dead7166add8",
		tiers: ["720p", "1080p"],
		support: [],
		pages: ["wan26", "wanFraming"],
	},
	{
		model: "vidu-q4",
		catalog: "52bfed0e7e12fa41091d186fe0f2243aea373c36bc958437a154d099458eefb4",
		rest: "428d7f9051e0e5a28b38eba4cf456446920c9455b4d7695b07f29a0f69e79f53",
		tiers: ["540p", "720p", "1080p", "2k", "4k"],
		support: ["540p", "720p"],
		pages: ["vidu", "viduFraming"],
		framing: [
			"viduFraming",
			"Vidu Q4 API Generation Modes on PoYo 01 Image to Video",
			"the video keeps the image's aspect ratio",
		],
	},
	{
		model: "seedance-1.0-pro",
		catalog: "f164c89da6c0b4c808f49a4444486aa590ef3b5fbe5b63dd18558eba3c94e2a9",
		tiers: ["720p", "1080p"],
		support: [],
		pages: ["seedance", "seedanceDefault", "seedanceCropping"],
	},
];

export function firstFrameEvidenceBinds(row: DerivedRow, record: FrameEvidence) {
	const { model, catalog, rest = catalog, tiers, support } = record;
	const operation = record.operation ?? firstFrameOperation;
	const framing = firstFrameFramingFor(model, operation);
	const key = { provider: "poyo", route: "POST /api/generate/submit", model, operation } as const;
	const kling21Tier = kling21StartTier(key);
	const hailuo = isPoyoHailuoStart(key);
	const scalar = !!kling21Tier || hailuo;
	if (scalar) {
		const slots = row.frames?.[operation];
		if (
			slots?.length !== 1 ||
			slots[0]?.wire !== "start_image_url" ||
			slots[0].role !== "start" ||
			slots[0].index !== undefined
		)
			return false;
	}
	if (
		row.model !== model ||
		row.route !== "POST /api/generate/submit" ||
		row.catalog !== catalog ||
		row.rest !== rest ||
		!row.operations.includes(operation) ||
		!row.inputs.includes(scalar ? "start_image_url" : "image_urls") ||
		!framing ||
		support.length !== framing.tiers.length ||
		!support.every((tier) => tiers.includes(tier) && firstFrameShape(framing, tier))
	)
		return false;
	const excluded = excludedOn(row, operation);
	if (
		row.options.some(
			({ field }) => ["ratio", "aspect_ratio"].includes(field) && !excluded.has(field),
		)
	)
		return false;
	const resolution = row.options.find(({ field }) => field === "resolution");
	if (hailuo && (!record.pages.includes("hailuoPage") || record.framing?.[0] !== "hailuoHost"))
		return false;
	const start = klingO3StartTier(key);
	const fixed = start ?? kling21Tier ?? klingTurboStartTier(key);
	const guides = start
		? ["klingO3Guide"]
		: kling21Tier
			? ["kling21Page", "kling21Manual", "kling21Host"]
			: ["klingTurboPage", "klingTurboManual", "klingTurboHost"];
	if (fixed && (resolution || guides.some((page) => !record.pages.includes(page)))) return false;
	const values = fixed ? [fixed] : resolution && narrowedDomain(row, resolution, operation).values;
	const [page, name, rule] = record.framing ?? [];
	const follows =
		page &&
		name &&
		rule &&
		record.pages.includes(page) &&
		((reviewedPages[page]?.sha256 &&
			reviewedPages[page]?.quotes?.includes(name) &&
			reviewedPages[page]?.quotes?.includes(rule) &&
			(!record.operation ||
				(record.pairQuote && reviewedPages[page]?.quotes?.includes(record.pairQuote)))) ||
			reviewedPages[page]?.sections?.some(
				({ from, quotes = [] }) =>
					[from, ...quotes].some((quote) => name && quote.includes(name)) &&
					rule &&
					quotes.includes(rule),
			));
	return (
		values?.length === tiers.length &&
		tiers.every((tier) => values.includes(tier)) &&
		support.length > 0 === !!follows &&
		record.pages.every((page) => Object.hasOwn(reviewedPages, page))
	);
}

export function firstFrameEvidenceProblems(rows: readonly DerivedRow[]) {
	return firstFrameEvidence.flatMap((record) =>
		rows.some((row) => firstFrameEvidenceBinds(row, record))
			? []
			: [`${record.model} ${record.operation ?? firstFrameOperation} (C1 schema or tier evidence)`],
	);
}

/** Whole documentation sections, or a full stable Markdown digest on the model pages. */
export function firstFrameSourcePages(
	watched: readonly WatchedPage[],
	hostPages: readonly WatchedPage[],
): WatchedPage[] {
	return Object.entries(reviewedPages).flatMap(([id, page]) => {
		// Share Turbo's full guide with the host's watch. Other host watches can cover separate sections.
		const watches = page === klingTurboHost ? hostPages : watched;
		const existing = watches.find(({ url }) => url === page.url);
		if (existing) {
			if (!page.sha256 || page.sections || page.sha256 !== existing.sha256)
				throw new Error(`C1 evidence for ${page.url} disagrees with its existing watch.`);
			return [];
		}
		const models = new Set(
			firstFrameEvidence.filter(({ pages }) => pages.includes(id)).map(({ model }) => model),
		);
		return [
			{
				kind: "frame-source",
				url: page.url,
				note: `C1 first frame: ${[...models].join(", ")}`,
				...(page.sha256 && { sha256: page.sha256 }),
				...(page.sections && {
					quoted: { quotes: [], sections: page.sections, visibleHtml: page.visibleHtml },
				}),
			},
		];
	});
}
