import {
	kling25Default,
	kling25Maker,
	kling25Manual,
	kling25Model,
	kling25Page,
	kling25Ratios,
	kling25Spec,
	kling25Text,
} from "../video/kling25";
import { kling30Manual, klingO3Manual } from "../video/kling30-pair";
import { klingTurboPage } from "../video/kling30-turbo";
import { runwayImageBound } from "../video/runway";
import type { FrameBound, StatedSource } from "./evidence";
import { flashTextBounds } from "./flash-text";
import { flux31TextBounds } from "./flux31-text";
import { seedance2PairBounds } from "./seedance2-frames";
import { seedance2TextBounds } from "./seedance2-text";
import { standardAuto } from "./seedance26";
import { klingO34K, poyoDocsPage, runway } from "./sources";

// Re-read 2026-12-10: both pages add the same response-body tables, output and billing notes and
// error examples, and rename "Query Task (By Cursor)" to "Query Task List". Create Task's request
// body is unchanged, so both quoted rows still stand.
const kling = (path: string, sha256: string, quote: string): StatedSource => ({
	url: `https://kling.ai/document-api/api/video/${path}/text-to-video.md`,
	accessedAt: "2026-12-10",
	quote,
	sha256,
});

/** A tier's label reading as a bound: its 16:9 frame's long edge and area. */
const labelBound = (tier: "720p" | "1080p" | "4k") =>
	({
		"720p": { edge: 1280, area: 1280 * 720 },
		"1080p": { edge: 1920, area: 1920 * 1080 },
		"4k": { edge: 3840, area: 3840 * 2160 },
	})[tier];
/** Kling's three text ratios, as each Kling bound's sources document them. */
const klingRatios = ["16:9", "9:16", "1:1"];
const kling26Tiers = [
	"| `settings.resolution` | string | No | `720p` | `720p`, `1080p` | The resolution of the generated video |",
	"| `settings.aspect_ratio` | string | No | `16:9` | `16:9`, `9:16`, `1:1` | The aspect ratio (width:height) of the generated video frames |",
].join("\n");
// Kling lists 720p and 1080p only. New text requests send the ratio explicitly.
// The picker starts at Kling’s documented default.
const kling25Bound: FrameBound = {
	model: kling25Model,
	operations: [kling25Text.operation],
	tier: null,
	ratios: kling25Ratios,
	defaultRatio: kling25Default,
	...labelBound("1080p"),
	sources: [
		{
			url: kling25Maker.url,
			sha256: kling25Maker.sha256,
			accessedAt: "2026-12-23",
			quote: kling25Maker.quotes.join("\n"),
		},
	],
};
export const kling25Evidence = {
	spec: kling25Spec,
	guides: [kling25Page, kling25Manual, kling25Maker],
	bound: kling25Bound,
};
const kling30 = (quote: string) => poyoDocsPage("kling-3-0", kling30Manual.sha256, quote);
const kling30Ratios = kling30(
	"**Aspect Ratios**: 1:1 (square), 16:9 (landscape), and 9:16 (portrait)",
);
const klingO3 = (quote: string) => poyoDocsPage("kling-o3", klingO3Manual.sha256, quote);
const kling30Turbo = (quote: string): StatedSource => ({
	url: klingTurboPage.url,
	accessedAt: "2026-12-08",
	quote,
	sha256: klingTurboPage.sha256,
});
const kling30TurboSources = [
	kling30Turbo("Standard (720p) and Pro (1080p) models available."),
	kling30Turbo('- Options: `"16:9"`, `"9:16"`, `"1:1"`'),
];

/**
 * Bounds for text and frame rows, each from the vendor's or Poyo.ai's own
 * page (docs first). A bound covers every frame the row's tier can return at the ratios the vendor
 * documents for that mode.
 */
export const frameBounds: readonly FrameBound[] = [
	...flashTextBounds,
	...flux31TextBounds,
	...seedance2TextBounds,
	...seedance2PairBounds,
	standardAuto,
	runwayImageBound,
	// Runway's text entry for gen4.5 states 1280×720 and 720×1280 alone. Poyo.ai's six ratios match
	// Runway's image_to_video gen4.5 set instead, so Poyo.ai's text route is not a confirmed match
	// for either entry; the bound covers only the two ratios both state, and the other four stay held.
	{
		model: "runway-gen-4.5",
		operations: ["text-to-video"],
		tier: null,
		ratios: ["16:9", "9:16"],
		...labelBound("720p"),
		sources: [
			runway(
				"`ratio` (string, required) - one of `1280:720`, `720:1280`. The resolution of the output video.",
			),
		],
	},
	// 2026-12-18 Markdown SHA-256 ef7df80f8f895b601a2b080da9858b875f02145c9df47a8608c55268f4942f95.
	// BytePlus Markdown 275, 289–304. The Pro examples repeat the same sizes at 5 and 10 s.
	// At 720p, 1504×640 has the longest edge and largest area. At 1080p,
	// 1920×1088 and 1664×1248 exceed the area cap, 2176×928 exceeds the edge cap,
	// and 1440×1440 meets the area cap.
	...(
		[
			[
				"720p",
				1504,
				1504 * 640,
				["|720p |16:9 |1248×704 |", "||4:3 |1120×832 |", "||1:1 |960×960 |", "||21:9 |1504×640 |"],
			],
			[
				"1080p",
				2176,
				1920 * 1088,
				[
					"|1080p |16:9 |1920×1088 |",
					"||4:3 |1664×1248 |",
					"||1:1 |1440×1440 |",
					"||21:9 |2176×928 |",
				],
			],
		] as const
	).map(
		([tier, edge, area, rows]): FrameBound => ({
			model: "seedance-1.0-pro",
			tier,
			edge,
			area,
			sources: [
				{
					url: "https://docs.byteplus.com/docs/en/modelark/model-pricing.md",
					accessedAt: "2026-12-18",
					quote: rows.join("\n"),
				},
			],
		}),
	),
	...(
		[
			[
				"720p",
				"720P tier: The available video resolutions and their corresponding video aspect ratios are: 1280*720 : 16:9. 720*1280 : 9:16. 960*960 : 1:1. 1088*832 : 4:3. 832*1088 : 3:4.",
			],
			[
				"1080p",
				"1080P tier: The available video resolutions and their corresponding video aspect ratios are: 1920*1080 : 16:9. 1080*1920 : 9:16. 1440*1440 : 1:1. 1632*1248 : 4:3. 1248*1632 : 3:4.",
			],
		] as const
	).map(
		([tier, quote]): FrameBound => ({
			model: "wan2.6-text-to-video",
			tier,
			...labelBound(tier),
			sources: [
				{
					url: "https://www.alibabacloud.com/help/en/model-studio/legacy-wan-text-to-video-api-reference",
					accessedAt: "2026-12-11",
					// The sentence that ties wan2.6-t2v to these tiers, then the tier's full frame list.
					quote: `wan2.6-t2v : Default value is 1920*1080 (1080P). Available resolutions: all resolutions corresponding to 720P and 1080P.\n${quote}`,
				},
			],
		}),
	),
	kling25Bound,
	// Kling 2.6 documents the same two tiers and three text ratios.
	{
		model: "kling-2.6",
		tier: null,
		ratios: klingRatios,
		...labelBound("1080p"),
		sources: [
			kling(
				"2-6",
				"27fb45e002f27c44cf58ffca2b82410854f8730be9562dbd4b210b42a605b848",
				kling26Tiers,
			),
		],
	},
	// Poyo.ai states each Kling 3.0 ID's tier. Its "2K" and "1K" are those tiers' approximate widths:
	// Kling documents 720p, 1080p and 4K alone for 3.0, Poyo.ai sends 4K through its own `/4K` ID,
	// and Runway, which hosts the same pro and standard models, sizes their text output at 1080p and
	// 720p, not DCI 2K.
	{
		model: "kling-3.0-turbo/pro",
		tier: null,
		ratios: klingRatios,
		...labelBound("1080p"),
		sources: kling30TurboSources,
	},
	{
		model: "kling-3.0-turbo/standard",
		tier: null,
		ratios: klingRatios,
		...labelBound("720p"),
		sources: kling30TurboSources,
	},
	{
		model: "kling-3.0/pro",
		tier: null,
		ratios: klingRatios,
		...labelBound("1080p"),
		sources: [
			kling30("Full HD resolution (1080p/2K), sharper and more detailed output"),
			kling30Ratios,
			runway(
				"`ratio` (string, required) - one of `1920:1080`, `1080:1920`, `1440:1440`. The resolution of the output video.",
			),
		],
	},
	{
		model: "kling-3.0/standard",
		tier: null,
		ratios: klingRatios,
		...labelBound("720p"),
		sources: [
			kling30(kling30Manual.quote),
			kling30Ratios,
			runway(
				"`ratio` (string, required) - one of `1280:720`, `720:1280`, `960:960`. The resolution of the output video.",
			),
		],
	},
	// Kling O3's pro and standard state only a quality on Poyo.ai's page, and Kling's own documentation
	// never says "O3", so they bind only to a host's O3 entries (owner decisions, 2026-12-10): Runway's
	// `klingO3_pro` and `klingO3_standard` text entries, whose three sizes match Poyo.ai's three ratios.
	...(
		[
			["kling-o3/pro", "klingO3_pro", "1080p", "`1920:1080`, `1080:1920`, `1440:1440`"],
			["kling-o3/standard", "klingO3_standard", "720p", "`1280:720`, `720:1280`, `960:960`"],
		] as const
	).map(
		([model, runwayModel, tier, sizes]): FrameBound => ({
			model,
			tier: null,
			ratios: klingRatios,
			...labelBound(tier),
			host: "Runway",
			sources: [
				klingO3(
					"**Aspect Ratios**: `1:1`, `16:9`, and `9:16` are supported for text-to-video and reference-to-video. `aspect_ratio` is ignored in image-to-video",
				),
				runway(
					[
						`#### POST /v1/text_to_video - model \`${runwayModel}\``,
						`- \`ratio\` (string, required) - one of ${sizes}. The resolution of the output video.`,
					].join("\n"),
				),
			],
		}),
	),
	// AI/ML API hosts Hailuo 02 under MiniMax's name (`minimax/hailuo-02`) and sizes both its tiers;
	// MiniMax itself states none. Its text row sends no tier, so the bound is the larger. Hailuo 02 Pro
	// has no such name on the page, so its text key stays frame-held.
	{
		model: "hailuo-02",
		tier: null,
		...labelBound("1080p"),
		host: "AI/ML API",
		sources: [
			{
				url: "https://docs.aimlapi.com/api-references/video-models/minimax/hailuo-02.md",
				accessedAt: "2026-12-10",
				quote: [
					'"model":{"type":"string","enum":["minimax/hailuo-02"]}',
					'"resolution":{"type":"string","enum":["768P","1080P"],"default":"768P","description":"The dimensions of the video display. 1080p corresponds to 1920 x 1080 pixels, 768p corresponds to 1366 x 768 pixels."}',
				].join("\n"),
				sha256: "f5c7c8389936a1970cec78030c97f61078008b23c096bf11ed5c083215ea044f",
			},
		],
	},
	// Every reading of 4K is over the caps, so its label frame only holds the cell with the envelope.
	// Kling O3 4K's reference cells read Poyo.ai's native 4K alone: no source sizes a reference
	// request, and Runway's exact sizes are its text endpoint's.
	{
		model: "kling-o3/4K",
		tier: "4k",
		...labelBound("4k"),
		ratios: klingRatios,
		operations: ["reference-to-video"],
		sources: [klingO34K],
	},
	{
		model: "kling-3.0/4K",
		tier: "4k",
		...labelBound("4k"),
		sources: [
			poyoDocsPage(
				"kling-3-0-4k",
				"6db22971332d2c8fa5a61e000751c0e75e9b65e9e118db3774e76eae2dd022ef",
				"Native 4K resolution output",
			),
		],
	},
];
