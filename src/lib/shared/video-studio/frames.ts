// The nominal frame of each Poyo.ai video cell and its verdict under D6 until G14 (catalog
// engine spec, "Frames"). A cell is one value of each frame-bearing field. Its frame comes, in
// order, from a stated frame or bound with provenance, an explicit `W*H` value, or a label reading
// (tier × ratio, case-insensitive, with a tier in the model ID such as `/4K`). G14 moves the stated
// frames and codec cells into its own records and widens the caps through `videoCellEligible`.
import { isFrameOperation } from "../media-catalog/frame-roles";
import type { Cell } from "./cells";
import {
	type FirstFrameRecords,
	firstFrameFramingFor,
	firstFrameShape,
} from "./first-frame-framing";
import { type Frame, fitsLabelFrame, labelFrameLimits } from "./frame-limits";
import { frameAt, statedShape } from "./frame-shape";
import { referenceOperations } from "./poyo-references";

/** A stated frame or bound: the page and its words, with the body's SHA-256 where it reproduces. */
export type StatedSource = {
	readonly url: string;
	readonly accessedAt: string;
	readonly quote: string;
	readonly sha256?: string;
};
/** A frame Siluet measured on a real clip: the clip, when, and its `moov` box's SHA-256. */
export type MeasuredSource = {
	readonly clip: string;
	readonly measuredAt: string;
	readonly moovSha256: string;
};
export type FrameSource = StatedSource | MeasuredSource;

/** One stated frame of one tier and ratio on the rows of one model family. */
export type StatedFrame = {
	readonly models: readonly string[];
	readonly tier: string;
	readonly ratio: string;
	readonly width: number;
	readonly height: number;
	readonly sources: readonly FrameSource[];
	/** The operations whose requests its sources size; absent, every operation. */
	readonly operations?: readonly string[];
};

/** A bound on every frame of one tier, on a row without a ratio or tier field. */
export type FrameBound = {
	readonly model: string;
	/** The tier the bound covers, or null for a row with no tier field. */
	readonly tier: string | null;
	readonly edge: number;
	readonly area: number;
	/** The ratios the bound covers; absent, every ratio, and a cell may omit its ratio. */
	readonly ratios?: readonly string[];
	/**
	 * The ratio the source documents as its default, one of `ratios`. Only with it does a cell that
	 * omits the ratio take a ratio-scoped bound; a source that requires a ratio (Runway's) has none.
	 */
	readonly defaultRatio?: string;
	readonly sources: readonly StatedSource[];
	/**
	 * The host whose pages alone size the row, serving the model under its name (owner decisions,
	 * 2026-12-10); Review names it beside the bound.
	 */
	readonly host?: string;
	/**
	 * The operations a bound alone covers: on them it sizes every cell of its tier and ratios, before
	 * any stated frame, where a source states the tier but no frame of that operation. Absent, the
	 * bound covers every operation's cells that omit a tier or ratio.
	 */
	readonly operations?: readonly string[];
};

/** A row whose text mode reads `auto` as 16:9, in the row's own words. */
export type AutoNote = { readonly model: string; readonly quote: string };

/**
 * A tier that bounds area rather than its label's height, or whose frame no source states for the
 * mode: these ratios may come out over Gallery's limits, so they stay held (D).
 */
export type AreaTier = {
	readonly model: string;
	readonly tier: string;
	readonly ratios: readonly string[];
	readonly reason: string;
};

/** A label reading recorded with the row's own words where no page states its frame. */
export type LabelNote = { readonly model: string; readonly tier: string } & StatedSource;

/**
 * Where a frame record's quote stands: a reviewed docs page at its SHA-256, as page-reviews.json
 * records it under `following`, or a field's description in the row's catalog or REST schema at
 * that schema's SHA-256.
 */
export type FrameEvidence =
	| (StatedSource & { readonly kind: "page"; readonly sha256: string })
	| {
			readonly kind: "schema";
			readonly source: "catalog" | "rest";
			readonly field: string;
			readonly sha256: string;
			readonly quote: string;
	  }
	/**
	 * A row whose ratio no quote or frame-mode example ties to image mode (decision 4): its catalog
	 * `aspect_ratio` at this digest, with the description's words where it has one.
	 */
	| {
			readonly kind: "ratio";
			readonly source: "catalog";
			readonly field: "aspect_ratio";
			readonly sha256: string;
			readonly quote?: string;
	  }
	/**
	 * Where Poyo.ai says nothing for the mode, the model maker's own pages (decisions, "Vendor frame
	 * evidence"): `quote` is the sentence that names the mode, standing in one of `sources`, each of
	 * which `catalog:drift` watches. Only a `prose` record may cite them, and only for the `tiers`
	 * and `ratios` those quotes state: a cell outside them stays held.
	 */
	| {
			readonly kind: "vendor";
			readonly quote: string;
			readonly sources: readonly StatedSource[];
			readonly tiers: readonly string[];
			readonly ratios: readonly string[];
			/**
			 * The host whose pages tie the ratio to the mode, where a host serving the model under its
			 * name does rather than the maker (owner decisions, 2026-12-10); Review names it.
			 */
			readonly host?: string;
			/** Beside a host, the model maker whose own pages also tie the ratio to the mode. */
			readonly maker?: string;
	  };

/**
 * A frame operation whose output follows its starting frame (G8, decision 4): its source quotes
 * that, bound by SHA-256. Its tiers are offered within their shape bound. `auto` is the row's words
 * where its `auto` or `adaptive` value follows the input image; without them those values stay
 * unknown on the frame operation. Where Poyo.ai says nothing about that value, `autoSources` may
 * quote the model maker's own pages for that mode instead (decisions, "Vendor frame evidence"):
 * `auto` then stands in one of them, and `catalog:drift` watches each.
 */
export type InputFollowing = {
	readonly model: string;
	readonly operations: readonly string[];
	readonly source: FrameEvidence;
	readonly auto?: string;
	readonly autoSources?: readonly StatedSource[];
	/** With `autoSources`: the one value and the tiers the vendor's words cover. */
	readonly autoValue?: string;
	readonly autoTiers?: readonly string[];
};

/**
 * A frame operation that sends its chosen ratio as setting the output (G8), or a
 * reference mode whose source ties its ratio to that mode (G8b): a reviewed note bound
 * to its source's SHA-256 that quotes the per-key evidence. Its cells read as its text cells do.
 * `prose` quotes a sentence (a field description, or a page's words under `ratios`); `example`
 * binds the page's own example request, which must send non-empty media and an explicit ratio and
 * name the record's own model.
 */
export type ExplicitRatio = {
	readonly model: string;
	readonly operations: readonly string[];
	readonly rule: "prose" | "example";
	readonly source: FrameEvidence;
};

/** Alibaba Cloud's Wan 3.0 pages, which render a per-request trace ID, so are watched by quote. */
const alibabaWan3 = (page: "guide" | "api-reference", quote: string): StatedSource => ({
	url: `https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-${page}`,
	accessedAt: "2026-12-08",
	quote,
});
/**
 * Alibaba Cloud names one model for every Wan 3.0 mode, and for each frame mode says `adaptive`
 * matches the first frame's aspect ratio. Poyo.ai's `wan3.0-*` IDs carry the same names.
 */
const wan3Models =
	"wan3.0-video / wan3.0-video-prime are All-in-One models that cover all of the following task types without switching model names.";
const wan3Adaptive = "the model automatically matches the aspect ratio of the first frame";
const wan3ReferenceMode =
	"Parameter settings : ratio is recommended to be set to adaptive (adaptive to the reference assets), and duration to 2~30 s or -1.";
const wan3OutputVideo = alibabaWan3(
	"guide",
	"Output video Resolution : 480P, 720P, 1080P (default). Aspect ratio : 16:9, 4:3, 1:1, 3:4, 9:16, adaptive (default, adapts to the input media).",
);
const wan3FrameModes = alibabaWan3(
	"guide",
	[
		wan3Models,
		`First frame to video Set type to first_frame It is recommended to set ratio to adaptive ; ${wan3Adaptive}`,
		`First and last frames to video Set type to first_frame and last_frame It is recommended to set ratio to adaptive ; ${wan3Adaptive}`,
	].join("\n"),
);

// Runway's API reference, a host serving each model it names under that model's name. Re-read
// 2026-12-09 (`07778eb` to `6f4bb67`): the page now prints descriptions it had cut short and changed
// other models' fields; every quoted ratio line is unchanged. Re-read 2026-12-10 (`6f4bb67` to
// `6f437cf`): it changes other models' fields again, such as HappyWan's edit mode and music, while
// the Gen-4.5, Kling 3.0 and Kling O3 4K text sections only print descriptions in full; every quoted
// ratio line still stands under its own model. Its Seedance 2.0, 2.0 Mini, 2.5 and Kling O3 entries,
// read the same day at `6f437cf`, carry the lines quoted below. Re-read later that day (`6f437cf` to
// `73f0a2c`): it adds a Nano Banana 3 image entry and usage-pricing fields, and extends Seedance
// drafts from 7 to 14 days; every quoted line stands unchanged under its own model.
const runway = (quote: string): StatedSource => ({
	url: "https://docs.dev.runwayml.com/api.md",
	accessedAt: "2026-12-10",
	quote,
	sha256: "73f0a2c583245fa55376109426b6a05fd8ebd1fd9b481081423fa8055865e259",
});
/** A Poyo.ai docs page re-read 2026-12-11 at its digest. */
const poyoDocsPage = (slug: string, sha256: string, quote: string): StatedSource => ({
	url: `https://docs.poyo.ai/api-manual/video-series/${slug}.md`,
	accessedAt: "2026-12-11",
	quote,
	sha256,
});
/**
 * BytePlus ModelArk, ByteDance's own platform, renders each page's text as fragments of an embedded
 * document beside a per-request log ID, so its pages are watched by quote, each quote one fragment,
 * and by the mode and ratio sections of their embedded Markdown (`catalog:drift`).
 */
const byteplusPage = (slug: string, quote: string): StatedSource => ({
	url: `https://docs.byteplus.com/en/docs/modelark/${slug}`,
	accessedAt: "2026-12-10",
	quote,
});
const seedanceRatios = byteplusPage(
	"video-generation-tutorial",
	[
		"Specifies the output video aspect ratio. Supported values: 16:9, 4:3, 1:1, 3:4, 9:16, 21:9, and adaptive.",
		"Specifies the output video resolution. Supported values: 480p, 720p, 1080p, and 4k.",
	].join("\n"),
);
/**
 * BytePlus' API reference: under omni reference-to-video, reference-to-video takes a specified ratio
 * in both the Seedance 2.5 and 2.0 series, quoted as its embedded Markdown table writes the rows.
 */
const seedanceReferenceRatio = (() => {
	const cell =
		"Supports specifying an available aspect ratio or allowing the model to select one based on the prompt\\u003Cbr\\u003E\\u003Cbr\\u003E\\u003E Supports `adaptive` or a specified aspect ratio |";
	return byteplusPage(
		"create-video-generation-task-api",
		[
			"|Task type | |Dreamina\\\\-Seedance\\\\-2.5 series |Dreamina\\\\-Seedance\\\\-2.0 series |",
			"|Omni reference\\\\-to\\\\-video |Video editing \\u002F video extension |",
			`||Reference\\\\-to\\\\-video |${cell}${cell}`,
		].join("\n"),
	);
})();
/** Runway's image-to-video entries take Seedance's references with the same `ratio` as its keyframes. */
const runwaySeedanceReference =
	"- `promptImage` (string or array of object, required) - An image or array of images. Use position `first`/`last` for keyframe mode, or omit position for reference images. The two modes cannot be mixed.";
const seedance25Follows =
	"For first-frame and first-and-last-frame image-to-video, the model automatically preserves the aspect ratio of the first-frame image specified by";

const docsPage = (slug: string, sha256: string, quote: string): FrameEvidence => ({
	kind: "page",
	url: `https://docs.poyo.ai/api-manual/video-series/${slug}.md`,
	accessedAt: "2026-12-11",
	sha256,
	quote,
});
const both = ["first-frame-to-video", "first-and-last-frame-to-video"];
const first = ["first-frame-to-video"];

/** Frame operations quoted as following their starting frame, each with its source. */
export const inputFollowing: readonly InputFollowing[] = [
	{
		model: "h3-max",
		operations: both,
		source: docsPage(
			"h3-max",
			"eeb89cf4bd940e772cd1f6286d34d9028eb5f79f88e47ccd905d2b3d4193b646",
			"Image mode follows the starting image; do not pass `aspect_ratio`.",
		),
	},
	// The input-following frame rows without a ratio.
	{
		model: "h3-max-turbo",
		operations: both,
		source: docsPage(
			"h3-max-turbo",
			"725226b2f29c0e567028c4ddf3d5c60500d98cc5650938bfa29fd5c87e6775df",
			"Image-guided generation follows the first image's aspect ratio.",
		),
	},
	{
		model: "pixverse-v6-max",
		operations: first,
		source: docsPage(
			"pixverse-v6-max",
			"63f98400bf898f2e2bdf3a2d176895736f32ef8786260cc55be32c7c4c1c76bb",
			"The output follows the image, so do not send `aspect_ratio`.",
		),
	},
	{
		model: "kling-4.0-flash",
		operations: first,
		source: {
			kind: "schema",
			source: "rest",
			field: "aspect_ratio",
			sha256: "342ad3332db12a8c5c7ad0404480f17e1919dd3d7ea9529b7dcee33a47708397",
			quote: "those modes follow the aspect ratio of the starting frame",
		},
	},
	{
		model: "seedance-2.5-flash",
		operations: both,
		source: {
			kind: "schema",
			source: "catalog",
			field: "aspect_ratio",
			sha256: "d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86",
			quote:
				"Use auto when image_urls is provided; the output then follows the aspect ratio of the first frame.",
		},
		auto: "Use auto when image_urls is provided; the output then follows the aspect ratio of the first frame.",
	},
	// Input-following rows whose ratio no quote or frame-mode example ties to image mode. `auto` is offered
	// only where it is quoted as following the image.
	...(
		[
			[
				"flux-3-max/image-to-video",
				both,
				"64722df30e44256420636bed523ffbc3a08afe3d5ee76dc36128ec35b811e1ff",
				"Output aspect ratio.",
				"follows the first image for image or keyframe input",
			],
			[
				"flux-3/image-to-video",
				first,
				"aed6ace1167e8e0ca5b9b7d6ef919d925c7bc992e64dc8bbccbe963dde13a95c",
				"Output aspect ratio (all Flux 3 models).",
			],
			[
				"flux-3/first-last-frame-to-video",
				["first-and-last-frame-to-video"],
				"aed6ace1167e8e0ca5b9b7d6ef919d925c7bc992e64dc8bbccbe963dde13a95c",
				"Output aspect ratio (all Flux 3 models).",
			],
			...(
				[
					["ltx-2.5-fast", "d8a0f9f840792c62ea25dafd0e34d1ca930519b5aafed8df479d8e6de751a7b5"],
					["ltx-2.5-pro", "d2971b4708dbf60f5dae1c8805c5b8f6794f1bfaad2b44499fea6168b35b7fe2"],
				] as const
			).map(([model, sha256]) => [
				model,
				both,
				sha256,
				"Output aspect ratio.",
				"auto (follow the input image) for image-to-video",
			]),
			[
				"seedance-2-mini",
				both,
				"7613c4abce786c08d7b404df7609ca797ef0ec84c1c9a8acd9db9cadbb7ed390",
				"Optional output video aspect ratio.",
			],
			[
				"wan2.7-image-to-video",
				both,
				"46fae0dfb47db7ac30c168e6619786b4ff3e1361cbb9ae00d9c038c631741919",
			],
			// Seedance 2's one frame-mode example sends a ratio with two frames (T7); its first frame
			// and seedance-2-fast have none.
			[
				"seedance-2",
				first,
				"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
				"Optional output video aspect ratio.",
			],
			[
				"seedance-2-fast",
				both,
				"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
				"Optional output video aspect ratio.",
			],
		] as [string, readonly string[], string, string?, string?][]
	).map(
		([model, operations, sha256, quote, auto]): InputFollowing => ({
			model,
			operations,
			source: {
				kind: "ratio",
				source: "catalog",
				field: "aspect_ratio",
				sha256,
				...(quote && { quote }),
			},
			...(auto && { auto }),
		}),
	),
	// Wan 3.0's `adaptive` follows the first frame on Alibaba Cloud's words for each frame mode.
	...["wan3.0-image-to-video", "wan3.0-prime-image-to-video"].map(
		(model): InputFollowing => ({
			model,
			operations: both,
			source: {
				kind: "ratio",
				source: "catalog",
				field: "aspect_ratio",
				sha256: "7842eed6cc1b7324c459565479bfd9860935754a610580aaf99563e1663ee23b",
			},
			auto: wan3Adaptive,
			autoSources: [wan3FrameModes, wan3OutputVideo],
			autoValue: "adaptive",
			autoTiers: ["480p", "720p", "1080p"],
		}),
	),
	// Seedance 2.5's frame mode sends `auto`, its only frame-mode value on Poyo.ai's page. BytePlus
	// allows only `adaptive` in those modes for the 2.5 series and says the model keeps the first
	// frame's aspect ratio there; its 1080p and 4k are codec-held whatever the frame. Conflict,
	// recorded: Runway's `seedance2_5` image-to-video entry takes a `ratio` in keyframe mode too, so
	// Runway is no source here. Poyo.ai sends none there, so the maker's words stand for Poyo.ai's
	// `auto`, as a ceiling.
	{
		model: "seedance-2.5",
		operations: both,
		source: {
			kind: "ratio",
			source: "catalog",
			field: "aspect_ratio",
			sha256: "a111be3789d0bad2c0c918fc59ff626db35f64e5aae6af68c670cbe5f8c3c921",
		},
		auto: seedance25Follows,
		autoSources: [
			byteplusPage(
				"create-video-generation-task-api",
				[
					"For video editing and extension, the model selects the video to edit or extend based on the prompt intent, then automatically preserves the aspect ratio of the selected video.",
					seedance25Follows,
					"* **Seedance\\\\-2.5**: Default `720p`; Options `480p`, `720p`, `1080p`, `4k`",
				].join("\n"),
			),
			poyoDocsPage(
				"seedance-2.5",
				"33f507ca19837b8d6ab9606b973e19a7bcf6e594a0859f66169b63e92f063946",
				"`image_urls` accepts up to two images. Frame mode and reference mode are separate input modes, and frame mode uses `aspect_ratio: auto`.",
			),
		],
		autoValue: "auto",
		autoTiers: ["480p", "720p"],
	},
];

const modelPage = (slug: string, sha256: string, quote: string): FrameEvidence => ({
	kind: "page",
	url: `https://poyo.ai/models/${slug}/llms.txt`,
	accessedAt: "2026-12-05",
	sha256,
	quote,
});
const last = ["first-and-last-frame-to-video"];
const reference = ["reference-to-video"];
const geminiRatio =
	"The aspect ratio of the generated video. 16:9 is landscape, and 9:16 is portrait.";

/**
 * Frame operations whose chosen ratio sets the output, each with its per-key evidence (G8's explicit-ratio rows): the
 * page's frame-mode example, which sends non-empty `image_urls` with `aspect_ratio`, or the
 * OpenAPI input's field description, recorded in page-reviews.json under `ratios`.
 */
export const explicitRatios: readonly ExplicitRatio[] = [
	{
		model: "flux-3.1/image-to-video",
		operations: first,
		rule: "example",
		source: modelPage(
			"flux-3-1",
			"b357f520c3779979f46f0a008488133ca61e5eb3fa68bd3b1e99b25ad5ebe7c7",
			"Image to video:",
		),
	},
	{
		model: "gemini-omni-1.1-flash",
		operations: last,
		rule: "example",
		source: modelPage(
			"gemini-omni-1-1-flash",
			"91b7de5954e73afc562d8cb4f4eefa9b3129898919ae3b7cd83ac0520fa49a1e",
			"First and last frame video:",
		),
	},
	{
		model: "gemini-omni-1.1-flash",
		operations: first,
		rule: "prose",
		source: {
			kind: "schema",
			source: "rest",
			field: "aspect_ratio",
			sha256: "cfd55ec1a364f53c50f254007b598c8fd42752bd69263ac7ebb0230d936aa171",
			quote: geminiRatio,
		},
	},
	{
		model: "gemini-omni-1.2-flash",
		operations: last,
		rule: "example",
		source: modelPage(
			"gemini-omni-1-2-flash",
			"4e9f73223c69c794341625fb4af1d14bc5f8740091dc01b9bc93978066182cae",
			"First and last frame video:",
		),
	},
	{
		model: "gemini-omni-1.2-flash",
		operations: first,
		rule: "prose",
		source: {
			kind: "schema",
			source: "rest",
			field: "aspect_ratio",
			sha256: "2ba54285b21efbfc23ce5128584e03f227851d7888c4f795440307e7f7d567ba",
			quote: geminiRatio,
		},
	},
	{
		model: "seedance-2",
		operations: last,
		rule: "example",
		source: modelPage(
			"seedance-2",
			"446ca4d0510edf6fa4ac6bbe3e79de3ba9324394197194e50102e53667be17b3",
			"Seedance 2 First and Last Frame:",
		),
	},
	// G8b: reference modes whose own source ties the ratio to reference mode. Each queueing group
	// registers its records as it queues; Vidu Q4's stays held by its example, which names no file.
	{
		model: "h3-max",
		operations: reference,
		rule: "prose",
		source: {
			kind: "page",
			url: "https://docs.poyo.ai/api-manual/video-series/h3-max.md",
			accessedAt: "2026-12-11",
			sha256: "eeb89cf4bd940e772cd1f6286d34d9028eb5f79f88e47ccd905d2b3d4193b646",
			quote: "Reference mode supports the same ratios plus `adaptive`, which is its default.",
		},
	},
	// The declared and open-absent reference rows: prose that names reference mode, or the model's
	// own reference example with a ratio.
	...(
		[
			[
				"grok-imagine-video-1.5",
				"2ce8f7e1cae03236586697aab234a4bf2a7d3af28a71afe4d07a9f4a8a1b0748",
				"Only for text and reference modes.",
			],
			[
				"happy-horse",
				"b6d466e548eaafbec500c17b2738bb26ed913feec0afc91282fa03d3afc65c00",
				"Output aspect ratio for text-to-video and reference-to-video",
			],
			[
				"happy-horse-1.1",
				"997dc360e2a13661ec4cfd9810b28465e96ab91cf2d60104f5782256009151f1",
				"Output aspect ratio for text-to-video and reference-to-video",
			],
		] as const
	).map(
		([model, sha256, quote]): ExplicitRatio => ({
			model,
			operations: reference,
			rule: "prose",
			source: { kind: "schema", source: "catalog", field: "aspect_ratio", sha256, quote },
		}),
	),
	{
		// Its example also sends reference video and audio, which G8b never sends.
		model: "seedance-2-fast",
		operations: reference,
		rule: "example",
		source: {
			kind: "page",
			url: "https://docs.poyo.ai/api-manual/video-series/seedance-2.md",
			accessedAt: "2026-12-03",
			sha256: "58e89ce6154b85d7b7b161cc950ff0c5c4cbc08c75b46859f1499072686890f7",
			quote: "seedance-2-fast-multimodal-reference:",
		},
	},
	{
		model: "wan2.7-reference-to-video",
		operations: reference,
		rule: "example",
		source: modelPage(
			"wan-2-7-video",
			"4d93888eb64c32f6bbcb83eb83fe87623739fb1c9ae0b8cf1773b6e7df20a968",
			"Reference to video:",
		),
	},
	// The closed-absent reference rows, which queue after the D4 acknowledgement.
	{
		model: "flux-3.1/reference-to-video",
		operations: reference,
		rule: "example",
		source: {
			kind: "page",
			url: "https://docs.poyo.ai/api-manual/video-series/flux-3-1.md",
			accessedAt: "2026-12-13",
			sha256: "6883359812f9bceb4b1783087e448fea14eaa119046121b87c25de5961c2c866",
			quote: "summary: Reference to video",
		},
	},
	...(
		[
			[
				"gemini-omni-1.1-flash",
				"gemini-omni-1-1-flash",
				"91b7de5954e73afc562d8cb4f4eefa9b3129898919ae3b7cd83ac0520fa49a1e",
			],
			[
				"gemini-omni-1.2-flash",
				"gemini-omni-1-2-flash",
				"4e9f73223c69c794341625fb4af1d14bc5f8740091dc01b9bc93978066182cae",
			],
		] as const
	).map(
		([model, slug, sha256]): ExplicitRatio => ({
			model,
			operations: reference,
			rule: "example",
			source: modelPage(slug, sha256, "Reference image video:"),
		}),
	),
	{
		model: "kling-4.0-flash",
		operations: reference,
		rule: "prose",
		source: {
			kind: "schema",
			source: "catalog",
			field: "aspect_ratio",
			sha256: "166d00d3f049e709803836134ac8ff379d845061f88dab5a85c17dd53927f39a",
			quote: "Output aspect ratio for text or reference generation only.",
		},
	},
	{
		// Its example also sends reference audio, which G8b never sends.
		model: "seedance-2.5-flash",
		operations: reference,
		rule: "example",
		source: {
			kind: "page",
			url: "https://docs.poyo.ai/api-manual/video-series/seedance-2-5-flash.md",
			accessedAt: "2026-12-11",
			sha256: "ab1294a7fba9877b01f3c3448595c92778abd820679c1e04fc8c3cf1ac469c3d",
			quote: "### Reference to Video",
		},
	},
	// Poyo.ai states no reference-mode frame for Wan 3.0. Alibaba Cloud's ratio sets "the generated
	// video" in every mode of its one All-in-One model, its output section lists Poyo.ai's five
	// ratios beside `adaptive`, and reference mode only recommends `adaptive`, which stays held.
	...["wan3.0-reference-to-video", "wan3.0-prime-reference-to-video"].map(
		(model): ExplicitRatio => ({
			model,
			operations: reference,
			rule: "prose",
			source: {
				kind: "vendor",
				quote: wan3ReferenceMode,
				tiers: ["480p", "720p", "1080p"],
				ratios: ["16:9", "4:3", "1:1", "3:4", "9:16"],
				sources: [
					alibabaWan3(
						"api-reference",
						[
							"Wan3.0 is an All-in-One reference-based video generation model that supports Text-to-Video , Image-to-Video (first frame/first-last frame), and Reference-based Video Generation .",
							"resolution string (Optional) Resolution tier of the generated video. Default value: 1080P . Valid values: 1080P 720P 480P ratio string (Optional) Aspect ratio of the generated video.",
						].join("\n"),
					),
					alibabaWan3(
						"guide",
						[
							wan3Models,
							wan3ReferenceMode,
							"Output video Resolution : 480P, 720P, 1080P (default). Aspect ratio : 16:9, 4:3, 1:1, 3:4, 9:16, adaptive (default, adapts to the input media).",
						].join("\n"),
					),
				],
			},
		}),
	),
	// Poyo.ai ties no Seedance 2.0, 2.0 Mini or 2.5 reference ratio to reference mode. Runway, which
	// hosts all three, takes their reference images on the endpoint whose `ratio` sets "the resolution
	// of the output video", and BytePlus names the ratios. A tier or ratio neither states stays held,
	// and so does `auto`; Seedance 2's 1080p cells read the stated frames above. Their 480p and 720p
	// cells read their labels, which differ from the sizes Runway and BytePlus list (853 × 480 against
	// 2.0's 864 × 496 at 480p 16:9, 1680 × 720 against 1470 × 630 at 720p 21:9); every listed size
	// fits D6, so D6's check of the file, not the label, decides Save, and Review promises no label
	// size there.
	...(
		[
			[
				"seedance-2",
				["480p", "720p", "1080p"],
				"#### POST /v1/image_to_video - model `seedance2`",
				"- `ratio` (string) - one of `992:432`, `864:496`, `752:560`, `640:640`, `560:752`, `496:864`, `1470:630`, `1280:720`, `1112:834`, `960:960`, `834:1112`, `720:1280`, `2206:946`, `1920:1080`, `1664:1248`, `1440:1440`, `1248:1664`, `1080:1920`, `3840:1646`, `3840:2160`, `3840:2880`, `3840:3840`, `2880:3840`, `2160:3840`. The resolution of the output video.",
			],
			[
				"seedance-2-mini",
				["480p", "720p"],
				"#### POST /v1/image_to_video - model `seedance2_mini`",
				"- `ratio` (string) - one of `992:432`, `864:496`, `752:560`, `640:640`, `560:752`, `496:864`, `1470:630`, `1280:720`, `1112:834`, `960:960`, `834:1112`, `720:1280`. The resolution of the output video. Seedance 2.0 Mini supports 480p and 720p only.",
			],
			[
				"seedance-2.5",
				["480p", "720p"],
				"#### POST /v1/image_to_video - model `seedance2_5`",
				"- `ratio` (string) - one of `992:432`, `854:480`, `752:560`, `640:640`, `560:752`, `480:854`, `1470:630`, `1280:720`, `1112:834`, `960:960`, `834:1112`, `720:1280`, `2206:946`, `1920:1080`, `1664:1248`, `1440:1440`, `1248:1664`, `1080:1920`, `3840:1646`, `3840:2160`, `3840:2880`, `3840:3840`, `2880:3840`, `2160:3840`. The resolution of the output video. Seedance 2.5 supports 480p, 720p, 1080p, and 4K.",
			],
		] as const
	).map(
		([model, tiers, heading, ratio]): ExplicitRatio => ({
			model,
			operations: reference,
			rule: "prose",
			source: {
				kind: "vendor",
				quote: runwaySeedanceReference,
				tiers,
				ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
				host: "Runway",
				maker: "BytePlus",
				sources: [
					runway([heading, runwaySeedanceReference, ratio].join("\n")),
					seedanceRatios,
					seedanceReferenceRatio,
				],
			},
		}),
	),
	// Kling O3's own field ties its ratio to reference mode, and Poyo.ai's native 4K holds every cell
	// (D). Its pro and standard stay frame-held there: Runway sizes only their text requests, and its
	// image endpoint requires a starting image, so no source sizes a reference-only request.
	{
		model: "kling-o3/4K",
		operations: ["reference-to-video"],
		rule: "prose",
		source: {
			kind: "schema",
			source: "catalog",
			field: "aspect_ratio",
			sha256: "9964baaeadb18556a7291ad8f3b4340ccbabf2d3eacf85f5d6570faf63c93225",
			quote: "Supported in `text-to-video` and `reference-to-video`.",
		},
	},
	{
		model: "vidu-q4",
		operations: reference,
		rule: "prose",
		source: {
			kind: "schema",
			source: "catalog",
			field: "aspect_ratio",
			sha256: "52bfed0e7e12fa41091d186fe0f2243aea373c36bc958437a154d099458eefb4",
			quote: "Output aspect ratio for reference-to-video.",
		},
	},
];

/** Poyo.ai's own statement of Kling O3 4K's tier, with no frame. */
const klingO34K: StatedSource = {
	url: "https://docs.poyo.ai/api-manual/video-series/kling-o3-4k.md",
	accessedAt: "2026-12-11",
	quote: "Native 4K resolution output",
	sha256: "e759c3aee8fc1964812d5814fdbea387abeec00f984f19ae329394a579d31dc9",
};
const bfl: StatedSource = {
	url: "https://docs.bfl.ml/flux_3/flux3_video.md",
	accessedAt: "2026-11-27",
	quote:
		"`uhd` at 16:9 delivers 3840 × 2176 rather than 3840 × 2160, the same way `fhd` delivers 1920 × 1088.",
};
const byteplus: StatedSource = {
	url: "https://docs.byteplus.com/en/docs/ModelArk/1520757",
	accessedAt: "2026-11-27",
	quote: "Width and height pixel values corresponding to different aspect ratios",
};
const ltx: StatedSource = {
	url: "https://docs.ltx.io/models/ltx-2-5.md",
	accessedAt: "2026-11-27",
	quote: "3840x2160",
};
// Flux 3's frame rows take the text model's stated frames, which classify only an over-cap
// cell as envelope on an input-following operation.
const flux3 = ["flux-3/text-to-video", "flux-3/image-to-video", "flux-3/first-last-frame-to-video"];
const seedance2 = ["seedance-2"];

/** Frames a vendor, Poyo.ai or a measured clip states for a tier and ratio. */
export const statedFrames: readonly StatedFrame[] = [
	// The Poyo.ai manual matches BFL's hd at 720p 16:9. Use the maker's hd/fhd
	// grid for explicit text, starting-frame and reference ratios, with no Flux 3 Gallery allowances.
	...(
		[
			["16:9", 1280, 704, 1920, 1088],
			["9:16", 704, 1280, 1088, 1920],
			["1:1", 960, 960, 1440, 1440],
			["21:9", 1440, 608, 2176, 928],
			["2:1", 1344, 672, 2016, 1024],
			["4:3", 1088, 800, 1632, 1216],
			["3:4", 800, 1088, 1216, 1632],
			["9:21", 608, 1440, 928, 2176],
		] as const
	).flatMap(([ratio, w, h, fw, fh]) => {
		const models = [
			"flux-3.1/text-to-video",
			"flux-3.1-fast/text-to-video",
			"flux-3.1/image-to-video",
			"flux-3.1/reference-to-video",
		];
		const sources = [
			{
				url: "https://docs.bfl.ml/flux_3_1/flux31_video_overview.md",
				accessedAt: "2026-12-13",
				quote: `| \`${ratio}\` | ${w} × ${h} | ${fw} × ${fh} |`,
				sha256: "4c58de26936ed52b12c1b637845e45eb9289e8c03312d1c60d351b6c3fed2c8d",
			},
		];
		return [
			{
				models,
				tier: "720p",
				ratio,
				width: w,
				height: h,
				sources:
					ratio === "16:9"
						? [
								...sources,
								{
									url: "https://docs.poyo.ai/api-manual/video-series/flux-3-1.md",
									accessedAt: "2026-12-13",
									quote: "For `16:9` output at `720p`, the rendered frame size is `1280×704`.",
									sha256: "6883359812f9bceb4b1783087e448fea14eaa119046121b87c25de5961c2c866",
								},
							]
						: sources,
			},
			{ models, tier: "1080p", ratio, width: fw, height: fh, sources },
		];
	}),
	...(
		[
			["21:9", 2176, 928],
			["2:1", 2016, 1024],
			["16:9", 1920, 1088],
			["4:3", 1632, 1216],
			["1:1", 1440, 1440],
			["3:4", 1216, 1632],
			["9:16", 1088, 1920],
		] as const
	).map(([ratio, width, height]) => ({
		models: flux3,
		tier: "1080p",
		ratio,
		width,
		height,
		sources: [bfl],
	})),
	...(
		[
			["21:9", 2206, 946],
			["16:9", 1920, 1080],
			["4:3", 1664, 1248],
			["1:1", 1440, 1440],
			["3:4", 1248, 1664],
			["9:16", 1080, 1920],
		] as const
	).map(([ratio, width, height]) => ({
		models: seedance2,
		tier: "1080p",
		ratio,
		width,
		height,
		sources: [byteplus],
	})),
	// MAGI-2's docs page states its 1080p frames, and the 21:9 one is over Gallery's limits.
	...(
		[
			["16:9", 1920, 1080],
			["9:16", 1080, 1920],
			["21:9", 2182, 950],
		] as const
	).map(([ratio, width, height]) => ({
		models: ["magi-2"],
		tier: "1080p",
		ratio,
		width,
		height,
		sources: [
			{
				url: "https://docs.poyo.ai/api-manual/video-series/magi-2.md",
				accessedAt: "2026-12-11",
				quote:
					"The frame size follows the aspect ratio, for example 1920×1080 at 16:9, 1080×1920 at 9:16 and 2182×950 at 21:9.",
				sha256: "fe807ae794df5ca7bc64787e775bdd8119819e358e3ae8a552aa4d99b5747b3c",
			},
		],
	})),
	{
		models: ["h3-max"],
		tier: "1080p",
		ratio: "21:9",
		width: 2200,
		height: 942,
		// The rendered page carries a live countdown, so its body's hash does not reproduce.
		sources: [
			{
				url: "https://poyo.ai/models/minimax-h3-max",
				accessedAt: "2026-11-28",
				quote: "The 1080p tier returned a 2200 × 942 widescreen file.",
			},
		],
	},
	{
		models: ["ltx-2.5-fast"],
		tier: "4k",
		ratio: "16:9",
		width: 3840,
		height: 2160,
		sources: [
			ltx,
			{
				clip: "ltx25-fast-4k50.mp4",
				measuredAt: "2026-11-27",
				moovSha256: "d61d1c9f9106a67abe4e032aa053bf891e16d4a0dbe8ea80ceb81c861179bf5e",
			},
		],
	},
	{
		models: ["ltx-2.5-fast"],
		tier: "4k",
		ratio: "9:16",
		width: 2160,
		height: 3840,
		sources: [ltx],
	},
	{
		models: ["ltx-2.5-fast"],
		tier: "1440p",
		ratio: "16:9",
		width: 2560,
		height: 1440,
		sources: [{ ...ltx, quote: "2560x1440" }],
	},
	{
		models: ["ltx-2.5-fast"],
		tier: "1440p",
		ratio: "9:16",
		width: 1440,
		height: 2560,
		sources: [{ ...ltx, quote: "1440x2560" }],
	},
	// Kling O3 4K's stated text sizes are over the caps, so they hold its text cells with the envelope.
	// Runway states them for its text endpoint alone; its reference cells take Poyo.ai's 4K bound.
	...(
		[
			["16:9", 3840, 2160],
			["9:16", 2160, 3840],
			["1:1", 2880, 2880],
		] as const
	).map(([ratio, width, height]) => ({
		models: ["kling-o3/4K"],
		tier: "4k",
		ratio,
		width,
		height,
		operations: ["text-to-video"],
		sources: [
			klingO34K,
			// Runway hosts the same model and states its three 4K text sizes.
			{
				url: "https://docs.dev.runwayml.com/api.md",
				accessedAt: "2026-12-10",
				quote:
					"`ratio` (string, required) - one of `3840:2160`, `2160:3840`, `2880:2880`. The resolution of the output video.",
				sha256: "73f0a2c583245fa55376109426b6a05fd8ebd1fd9b481081423fa8055865e259",
			},
		],
	})),
	{
		models: ["veo3.1-lite"],
		tier: "4k",
		ratio: "16:9",
		width: 3840,
		height: 2160,
		sources: [
			{
				clip: "veo31-lite-4k.mp4",
				measuredAt: "2026-11-27",
				moovSha256: "cc420b4c6936659e9f619fd6eea38986dfe2bc2da2e610dd9e76ee53b409bc1c",
			},
		],
	},
];

// Re-read 2026-12-10: both pages add the same response-body tables, output and billing notes and
// error examples, and rename "Query Task (By Cursor)" to "Query Task List". Create Task's request
// body is unchanged, so both quoted rows still stand.
const kling = (path: string, sha256: string, quote: string): StatedSource => ({
	url: `https://kling.ai/document-api/api/video/${path}/text-to-video.md`,
	accessedAt: "2026-12-10",
	quote,
	sha256,
});
const poyoDocs = (slug: string, sha256: string, quote: string): StatedSource => ({
	url: `https://docs.poyo.ai/api-manual/video-series/${slug}.md`,
	accessedAt: "2026-12-11",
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
const klingTiers = [
	"| `settings.resolution` | string | No | `720p` | `720p`, `1080p` | The resolution of the generated video |",
	"| `settings.aspect_ratio` | string | No | `16:9` | `16:9`, `9:16`, `1:1` | The aspect ratio (width:height) of the generated video frames |",
].join("\n");
const kling30 = (quote: string) =>
	poyoDocs("kling-3-0", "7ae2c743a6979c57c615ebe03d3a5e51c218c77ea9820a7cb8cf23aefe06e9d3", quote);
const kling30Ratios = kling30(
	"**Aspect Ratios**: 1:1 (square), 16:9 (landscape), and 9:16 (portrait)",
);
const klingO3 = (quote: string) =>
	poyoDocs("kling-o3", "ad11aafcbc4ff9c9dc9b04a050836a315064bef614ec5b051c77ff88bef54e41", quote);
const kling30Turbo = (quote: string): StatedSource => ({
	url: "https://poyo.ai/models/kling-3-0-turbo/llms.txt",
	accessedAt: "2026-12-08",
	quote,
	sha256: "9c1d248b16271c70008faea75ec1364f68e7b8f8a5636050e60836cbaf547bfe",
});
const kling30TurboSources = [
	kling30Turbo("Standard (720p) and Pro (1080p) models available."),
	kling30Turbo('- Options: `"16:9"`, `"9:16"`, `"1:1"`'),
];

/**
 * Bounds for text rows without a ratio or tier field, each from the vendor's or Poyo.ai's own
 * page (docs first). A bound covers every frame the row's tier can return at the ratios the vendor
 * documents for that mode. BytePlus and Alibaba Cloud render a per-request trace ID into each page,
 * so their bodies' hashes do not reproduce.
 */
export const frameBounds: readonly FrameBound[] = [
	// Runway's text entry for gen4.5 states 1280×720 and 720×1280 alone. Poyo.ai's six ratios match
	// Runway's image_to_video gen4.5 set instead, so Poyo.ai's text route is not a confirmed match
	// for either entry; the bound covers only the two ratios both state, and the other four stay held.
	{
		model: "runway-gen-4.5",
		tier: null,
		ratios: ["16:9", "9:16"],
		...labelBound("720p"),
		sources: [
			runway(
				"`ratio` (string, required) - one of `1280:720`, `720:1280`. The resolution of the output video.",
			),
		],
	},
	// The "Seedance-1.0-pro" billing examples' Long side × short side rows. At 720p the largest are
	// 1504×640 by edge and area; at 1080p, 1920×1088 and 1664×1248 are over the area cap, 2176×928 over
	// the edge cap, and 1440×1440 is at the caps.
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
					url: "https://docs.byteplus.com/en/docs/modelark/model-pricing#seedance-1-0-pro-price-examples",
					accessedAt: "2026-12-08",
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
	// Kling documents 720p and 1080p alone for 2.5 Turbo and 2.6, at three ratios, so 1080p bounds
	// whichever tier Poyo.ai sends. 2.5 Turbo Pro's row offers no ratio value, so its one cell omits
	// it and takes Kling's default, 16:9; a ratio a re-pin adds is bound only where Kling states it.
	{
		model: "kling-2.5-turbo-pro",
		tier: null,
		ratios: klingRatios,
		defaultRatio: "16:9",
		...labelBound("1080p"),
		sources: [
			kling(
				"2-5-turbo",
				"240b2d2e773dba8f1a6b7da51a1ca98ecfa89e854f76e19fbc08de3d1cbd04f2",
				klingTiers,
			),
		],
	},
	{
		model: "kling-2.6",
		tier: null,
		ratios: klingRatios,
		...labelBound("1080p"),
		sources: [
			kling("2-6", "27fb45e002f27c44cf58ffca2b82410854f8730be9562dbd4b210b42a605b848", klingTiers),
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
			kling30("HD resolution (\\~720p/1K)"),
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
			poyoDocs(
				"kling-3-0-4k",
				"6db22971332d2c8fa5a61e000751c0e75e9b65e9e118db3774e76eae2dd022ef",
				"Native 4K resolution output",
			),
		],
	},
];

/** Text modes whose `auto` is 16:9, quoted from each row's `aspect_ratio` description. */
export const textAutoNotes: readonly AutoNote[] = [
	{
		model: "ltx-2.5-fast",
		quote: "Defaults to 16:9 for text-to-video (where auto also means 16:9)",
	},
	{
		model: "ltx-2.5-pro",
		quote: "Defaults to 16:9 for text-to-video (where auto also means 16:9)",
	},
	{ model: "flux-3-max/text-to-video", quote: "auto uses 16:9 for text input" },
	{ model: "kling-4.0-flash", quote: "In text-to-video, auto is treated as 16:9" },
	{ model: "kling-4.0", quote: "Text defaults to 16:9 and treats auto as 16:9" },
];

/**
 * H3 Max's 1080p has 1920×1080's area at 21:9 (2200 × 942), and MAGI-2's at 21:9 (2182 × 950), so
 * 4:3 and 3:4 may exceed it.
 */
export const areaTiers: readonly AreaTier[] = [
	// MAGI-2's 1:1 at 1080p's area comes out around 1440 × 1440, exactly at the 2,073,600 px cap,
	// so it stays offered, as H3 Max's does. A frame rounded up past the cap fails D6 at Save rather
	// than being charged at another tier's price.
	{
		model: "magi-2",
		tier: "1080p",
		ratios: ["4:3", "3:4"],
		reason:
			"1080p is an area tier: 21:9 comes out at 2182×950, so this ratio may exceed the area cap",
	},
	{
		model: "h3-max",
		tier: "1080p",
		ratios: ["4:3", "3:4"],
		reason: "1080p is an area tier: this ratio may come out at 1664×1248, over the area cap",
	},
	// Alibaba Cloud states no reference-mode pixel size. Runware's Wan 3.0 table, for calls that set
	// width and height, lists 1648×1248 at 1080p ~4:3 (https://runware.ai/docs/models/alibaba-wan3-0,
	// read 2026-12-08), within 1% of the area cap, and reference mode recommends `adaptive`: were an
	// explicit ratio not heeded, 1080p could come out at 21:9, about 2520 px wide. A pinned source
	// stating reference mode's 1080p frames within D6, or an owner-approved paid check, reopens them.
	...["wan3.0-reference-to-video", "wan3.0-prime-reference-to-video"].map(
		(model): AreaTier => ({
			model,
			tier: "1080p",
			ratios: ["16:9", "4:3", "1:1", "3:4", "9:16"],
			reason:
				"no source states reference mode's 1080p frame; held until one does or a paid check measures it",
		}),
	),
	// ToAPIs states no MiniMax-H3-Max frame. Its 1080P may be the same area tier as Poyo.ai H3
	// Max's 1080p (G11a admission review), so 4:3 and 3:4 stay held until a source or check settles it.
	{
		model: "MiniMax-H3-Max",
		tier: "1080P",
		ratios: ["4:3", "3:4"],
		reason:
			"1080P may be an area tier, as Poyo.ai H3 Max's 1080p is: this frame may exceed the area cap",
	},
];

/** Turbo's pages say plain "1080p", read by its label: H3 Max's stated frame is not Turbo's. */
export const labelNotes: readonly LabelNote[] = [
	{
		model: "h3-max-turbo",
		tier: "1080p",
		url: "https://poyo.ai/models/minimax-h3-max-turbo",
		accessedAt: "2026-11-28",
		quote: "1080p (latent upscaled refinement)",
	},
];

/** Cells whose documented codec D6 refuses, whatever their frame. */
const codecCells: readonly { model: string; field: string; values: readonly string[] }[] = [
	{ model: "seedance-2.5", field: "resolution", values: ["1080p", "4k"] },
	{ model: "seedance-2", field: "resolution", values: ["4k"] },
	{ model: "kling-4.0", field: "dynamic_range", values: ["hdr"] },
];
export const codecReason = "D6 codec: 10-bit HEVC or HDR";

/**
 * The frame-bearing fields of a video row: tier, ratio or explicit frame, and dynamic range. A
 * ratio is `aspect_ratio` on most pages and `ratio` on Wan 3.0's (G11a Wan 3.0 amendment).
 */
export const frameFields = ["resolution", "aspect_ratio", "ratio", "dynamic_range"] as const;

/** A cell's ratio, on whichever ratio wire its row sends. */
export const cellRatio = (cell: Cell) => cell.aspect_ratio ?? cell.ratio;

/** One cell's verdict: offered within the caps, held over them, a codec D6 refuses, or unknown. */
export type CellVerdict =
	| { readonly state: "offered"; readonly frame: Frame; readonly basis: FrameBasis }
	| {
			readonly state: "envelope";
			readonly frame: Frame;
			readonly basis: FrameBasis;
			readonly reason: string;
	  }
	| { readonly state: "codec"; readonly reason: string }
	| { readonly state: "unknown"; readonly question: 11; readonly reason: string };
export type FrameBasis =
	| { readonly kind: "stated"; readonly sources: readonly FrameSource[] }
	| {
			readonly kind: "bound";
			readonly sources: readonly StatedSource[];
			/** The host whose pages alone state the bound, as the bound names it. */
			readonly host?: string;
	  }
	| { readonly kind: "explicit" }
	| { readonly kind: "label"; readonly note?: LabelNote }
	| { readonly kind: "first-frame"; readonly source: string; readonly shape: string }
	/** An input-following frame operation's tier, offered within its stated shape (G8). */
	| { readonly kind: "following"; readonly source: FrameEvidence; readonly shape: string };

const lower = (value: unknown) => String(value).toLowerCase();

/**
 * A tier's label height: `1080p` 1080, `1440p` 1440, `4K` 2160; null otherwise. `2K` names different
 * frames for different vendors, so it has no label reading.
 */
export function tierHeight(tier: string) {
	const value = tier.toLowerCase();
	if (/^\d+p$/.test(value)) return Number(value.slice(0, -1));
	if (value === "4k") return 2160;
	return null;
}

/** A `W:H` ratio, or null for `auto`, `adaptive` and anything else. */
function ratioOf(ratio: string) {
	const match = /^(\d+):(\d+)$/.exec(ratio);
	return match ? [Number(match[1]), Number(match[2])] : null;
}

/** The label reading of a tier and ratio: the tier is the short edge. */
export function labelFrame(tier: string, ratio: string): Frame | null {
	const height = tierHeight(tier);
	const parts = ratioOf(ratio);
	if (height === null || !parts) return null;
	const [a, b] = parts;
	return a >= b
		? { width: Math.round((height * a) / b), height }
		: { width: height, height: Math.round((height * b) / a) };
}

/** An explicit `W*H` value such as `832*480`, or null. */
export function explicitFrame(value: unknown): Frame | null {
	const match = typeof value === "string" ? /^(\d+)\*(\d+)$/.exec(value) : null;
	return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
}

/** The tier a model ID carries, such as `kling-3.0/4K`. */
export const idTier = (model: string) => /\/(\d+[kK])$/.exec(model)?.[1] ?? null;

const unknown = (reason: string): CellVerdict => ({ state: "unknown", question: 11, reason });

/** Records the verdict reads; tests pass their own to drop or add a bound. */
export type FrameRecords = {
	readonly stated?: readonly StatedFrame[];
	readonly bounds?: readonly FrameBound[];
	readonly autoNotes?: readonly AutoNote[];
	readonly areaTiers?: readonly AreaTier[];
	readonly following?: readonly InputFollowing[];
	readonly firstFrames?: FirstFrameRecords;
	readonly explicit?: readonly ExplicitRatio[];
};

/** The input-following record of one frame operation, if its source quotes one. */
export const followingRecord = (
	model: string,
	operation: string,
	records: readonly InputFollowing[] = inputFollowing,
) => records.find((entry) => entry.model === model && entry.operations.includes(operation));

/** The suffix an over-cap stated frame takes on an input-following operation. */
export const textModeFrame = "(text-mode frame; image mode follows the starting frame)";

const sized = (frame: Frame, basis: FrameBasis, over: string): CellVerdict =>
	fitsLabelFrame(frame)
		? { state: "offered", frame, basis }
		: basis.kind === "label"
			? unknown(`${over}: no stated frame`)
			: { state: "envelope", frame, basis, reason: `${over}: over Gallery's video frame limits` };

/**
 * One cell of an input-following frame operation (decision 4): a stated frame only classifies an
 * over-cap cell as envelope, a ratio of `auto` or `adaptive` follows the frame only where quoted,
 * and the tier is offered within its shape bound, its frame read at the stated shape.
 */
function followingVerdict(
	model: string,
	cell: Cell,
	record: InputFollowing,
	stated: readonly StatedFrame[],
): CellVerdict {
	const tier =
		typeof cell.resolution === "string"
			? cell.resolution.toLowerCase()
			: (idTier(model)?.toLowerCase() ?? undefined);
	const rawRatio = cellRatio(cell);
	const label = `${tier ?? "no tier"} × ${rawRatio ?? "no ratio"}`;
	if (tier === undefined) return unknown(`${label}: no documented frame bound`);
	if (rawRatio !== undefined) {
		const ratio = String(rawRatio);
		if (ratioOf(ratio)) {
			const frame = stated.find(
				(entry) =>
					entry.models.includes(model) &&
					lower(entry.tier) === tier &&
					entry.ratio === ratio &&
					(!entry.operations || entry.operations.includes("text-to-video")),
			);
			// A stated frame is the text mode's: over the caps it is held with the envelope, and one
			// that fits says nothing about image mode.
			if (frame && !fitsLabelFrame(frame))
				return {
					state: "envelope",
					frame: { width: frame.width, height: frame.height },
					basis: { kind: "stated", sources: frame.sources },
					reason: `${label}: over Gallery's video frame limits ${textModeFrame}`,
				};
			if (frame) return unknown(`${label}: the stated frame is the text mode's`);
		} else if (
			!record.auto ||
			!["auto", "adaptive"].includes(lower(ratio)) ||
			(record.autoSources &&
				(lower(ratio) !== record.autoValue || !record.autoTiers?.includes(tier)))
		)
			return unknown(`${label}: Poyo.ai does not say this value follows the starting frame`);
	}
	// Every other cell, an explicit ratio without a stated frame or a quoted `auto`, falls through to
	// the tier's shape bound: offered where `statedShape(tier)` gives one, its frame read there.
	const shape = statedShape(tier);
	if (!shape)
		return unknown(`${label}: no starting-frame shape fits Gallery's limits at this tier`);
	return {
		state: "offered",
		frame: frameAt(tier, shape.ratio),
		basis: { kind: "following", source: record.source, shape: shape.label },
	};
}

/**
 * The verdict of one cell of a row's operation: a codec reason first, then its frame from a
 * stated frame or bound, an explicit `W*H` value or its label. A cell over the caps is held with
 * the envelope only on a stated frame or bound; otherwise its frame is unknown (question 11). A
 * frame operation reads its cells as text does only through an explicit-ratio note; with an
 * input-following record they take its shape bound, and without either they are unknown.
 */
export function cellVerdict(
	model: string,
	cell: Cell,
	{
		stated = statedFrames,
		bounds = frameBounds,
		autoNotes = textAutoNotes,
		areaTiers: areas = areaTiers,
		following = inputFollowing,
		firstFrames,
		explicit: ratioNotes = explicitRatios,
	}: FrameRecords = {},
	operation = "text-to-video",
): CellVerdict {
	// A case-only alias is the same cell (`1080P` is `1080p`), for a codec value too.
	for (const codec of codecCells)
		if (
			codec.model === model &&
			codec.values.some((value) => lower(value) === lower(cell[codec.field]))
		)
			return { state: "codec", reason: codecReason };
	if (isFrameOperation(operation)) {
		const first = firstFrameFramingFor(model, operation, firstFrames);
		if (first) {
			const tier = String(cell.resolution ?? "no tier");
			if (cellRatio(cell) !== undefined)
				return unknown("This first-frame operation has no ratio field");
			const shape = firstFrameShape(first, tier);
			if (!shape || !first.source) {
				const reason = lower(tier) !== "1080p" && first.hold;
				return unknown(`${tier}: ${reason || "no qualified starting-frame range"}`);
			}
			return sized(
				frameAt(tier, shape.ratio),
				{ kind: "first-frame", source: first.source, shape: shape.label },
				tier,
			);
		}
		const record = followingRecord(model, operation, following);
		if (record) return followingVerdict(model, cell, record, stated);
		const ratioNote = ratioNotes.some(
			(entry) => entry.model === model && entry.operations.includes(operation),
		);
		if (!ratioNote) return unknown("no documented frame bound for image mode");
	}
	// A reference mode reads its cells as text does only through a record that ties its ratio to
	// reference mode (G8b); without one it fails closed. A vendor's record covers only the tiers
	// and ratios its pages state.
	if (referenceOperations.includes(operation)) {
		const ratioNote = ratioNotes.find(
			(entry) => entry.model === model && entry.operations.includes(operation),
		);
		if (!ratioNote) return unknown("no documented frame bound for reference mode");
		const { source } = ratioNote;
		const tier = typeof cell.resolution === "string" ? cell.resolution.toLowerCase() : undefined;
		const ratio = cellRatio(cell) === undefined ? undefined : String(cellRatio(cell));
		if (
			source.kind === "vendor" &&
			((tier !== undefined && !source.tiers.includes(tier)) ||
				(ratio !== undefined &&
					!source.ratios.includes(ratio) &&
					!["auto", "adaptive"].includes(lower(ratio))))
		)
			return unknown(
				`${tier ?? "no tier"} × ${ratio ?? "no ratio"}: outside the tiers and ratios the vendor documents`,
			);
	}
	const tier =
		typeof cell.resolution === "string"
			? cell.resolution.toLowerCase()
			: (idTier(model)?.toLowerCase() ?? undefined);
	const rawRatio = cellRatio(cell);
	const explicit = explicitFrame(rawRatio);
	if (explicit) return sized(explicit, { kind: "explicit" }, String(rawRatio));
	const label = `${tier ?? "no tier"} × ${rawRatio ?? "no ratio"}`;
	const covers = (entry: FrameBound) =>
		entry.model === model &&
		(entry.tier === null ? tier === undefined : lower(entry.tier) === lower(tier)) &&
		(!entry.ratios ||
			(rawRatio === undefined
				? entry.defaultRatio !== undefined
				: entry.ratios.includes(String(rawRatio))));
	// A bound scoped to an operation sizes its cells there before any stated frame; another bound
	// sizes only a cell that omits its tier or ratio.
	const scoped = bounds.find((entry) => entry.operations?.includes(operation) && covers(entry));
	if (scoped || tier === undefined || rawRatio === undefined) {
		const bound = scoped ?? bounds.find((entry) => !entry.operations && covers(entry));
		if (!bound) return unknown(`${label}: no documented frame bound`);
		const frame = { width: bound.edge, height: Math.floor(bound.area / bound.edge) };
		const basis: FrameBasis = {
			kind: "bound",
			sources: bound.sources,
			...(bound.host && { host: bound.host }),
		};
		return bound.edge <= labelFrameLimits.edge && bound.area <= labelFrameLimits.area
			? { state: "offered", frame, basis }
			: {
					state: "envelope",
					frame,
					basis,
					reason: `${label}: bound over Gallery's video frame limits`,
				};
	}
	let ratio = String(rawRatio);
	if (!ratioOf(ratio)) {
		// A text-16:9 note reads `auto` alone, on text-to-video only; `adaptive` or another named
		// ratio has no frame.
		if (
			operation !== "text-to-video" ||
			lower(ratio) !== "auto" ||
			!autoNotes.some((note) => note.model === model)
		)
			return unknown(`${label}: no stated frame`);
		ratio = "16:9";
	}
	const frame = stated.find(
		(entry) =>
			entry.models.includes(model) &&
			lower(entry.tier) === lower(tier) &&
			entry.ratio === ratio &&
			(!entry.operations || entry.operations.includes(operation)),
	);
	if (frame) {
		const dimensions = { width: frame.width, height: frame.height };
		const basis = { kind: "stated", sources: frame.sources } as const;
		// G14a qualifies the stated widescreen size on H3 Max's exact text cell.
		if (
			model === "h3-max" &&
			operation === "text-to-video" &&
			tier === "1080p" &&
			ratio === "21:9" &&
			frame.width === 2200 &&
			frame.height === 942
		)
			return { state: "offered", frame: dimensions, basis };
		return sized(dimensions, basis, label);
	}
	const area = areas.find(
		(entry) =>
			entry.model === model && lower(entry.tier) === lower(tier) && entry.ratios.includes(ratio),
	);
	if (area) return unknown(`${label}: ${area.reason}`);
	const read = labelFrame(tier, ratio);
	if (!read) return unknown(`${label}: no stated frame`);
	const note = labelNotes.find(
		(entry) => entry.model === model && lower(entry.tier) === lower(tier),
	);
	return sized(read, { kind: "label", ...(note && { note }) }, label);
}
