import { type OfferedCells, rectangular } from "../video-studio/cells";
import { videoPromptBytes } from "../video-studio/prompt-limit";
import { frameOperations, operationRoles } from "./frame-roles";
import { happyHorseFrameKey, happyHorseReferenceKey } from "./happyhorse";
import { happyWanComposers } from "./happywan";
import type { VideoComposerRow } from "./queue-row";
import {
	seedance2FrameModels,
	seedance2Ratios,
	seedance2TextSize,
	standardHdRatios,
} from "./seedance-2-frames";
import { extReferenceLimit } from "./seedance-ext";
import { h3FrameComposers, promptExpansion } from "./toapis/video/h3-frames";
import { hailuoFrameRows, hailuoTextRows } from "./toapis/video/hailuo";
import { adherence, klingFrameComposers, klingNegative } from "./toapis/video/legacy-kling-frames";
import { magiComposers } from "./toapis/video/magi";
import { grokReferenceLimit } from "./toapis-grok-frames";
import { toapisImageLinks } from "./toapis-image-links";
import { klingOmniReferenceLimit } from "./toapis-kling-omni";
import { kling4ReferenceLimit } from "./toapis-kling4";
import {
	miniImageAudioMax,
	miniSeedLimits,
	miniTextKey,
	miniVideoReferenceLimits,
} from "./toapis-mini";
import { viduAudioTypes, viduModels, viduMovement } from "./vidu-frames";

// 2026-12-21. Seedance 2 generation 220–232 and Flash 118–122 allow this
// singleton on text alone. Keep media rows on their original fields.
const webSearch = { wire: "tools", kind: "enum", values: ["web_search"], optional: true } as const;

const miniFields = [
	{ wire: "duration", kind: "integer", min: 4, max: 15, preselect: 10 },
	{ wire: "resolution", kind: "enum", values: ["480p", "720p"], preselect: "720p" },
	{
		wire: "aspect_ratio",
		kind: "enum",
		values: seedance2Ratios,
		preselect: "16:9",
	},
	{ wire: "generate_audio", kind: "boolean", preselect: true },
	{ wire: "seed", kind: "integer", optional: true, ...miniSeedLimits },
	{ wire: "watermark", kind: "boolean", optional: true },
] as const;

const mini = {
	key: miniTextKey,
	prompt: { min: 1, max: 4000, maxBytes: 4000, documented: false },
	fields: miniFields,
	combinations: [],
} as const satisfies VideoComposerRow;

export const miniLocalFrameKey = { ...mini.key, operation: "first-frame-to-video" } as const;
export const miniImageAudioKey = {
	...mini.key,
	operation: "multimodal-reference-to-video",
} as const;

/** Compare each Mini operation against the full documented domain in coverage. */
export const miniDocumentedFields = miniFields;

const miniReferences = [
	{
		...mini,
		key: { ...mini.key, operation: "image-reference-to-video" },
		references: {
			min: 1,
			max: 9,
			hint: { template: "image {n}", first: 1 },
			order: { caveat: true },
		},
	},
	{
		...mini,
		key: { ...mini.key, operation: "video-reference-to-video" },
		references: miniVideoReferenceLimits,
	},
	{
		...mini,
		key: miniImageAudioKey,
		// Public links have independent image and audio limits. W1 retains one local WAV.
		references: {
			min: 2,
			max: miniImageAudioMax,
			media: ["image", "audio"],
		},
	},
] as const satisfies readonly VideoComposerRow[];

const miniFrames = frameOperations.map(
	(operation) =>
		({
			...mini,
			key: { ...mini.key, operation },
			frames: operationRoles[operation].map((role) => ({ role })),
			...(operation === miniLocalFrameKey.operation && { localFrames: true as const }),
		}) satisfies VideoComposerRow,
);

// Standard and Fast share Mini’s fixed choices. Start at five seconds and use public links only.
export const seedance2FrameComposers = seedance2FrameModels.flatMap((model) =>
	frameOperations.map(
		(operation) =>
			({
				...mini,
				key: { ...mini.key, model, operation },
				fields: miniFields.map((field) =>
					field.wire === "duration" ? { ...field, preselect: 5 } : field,
				),
				frames: operationRoles[operation].map((role) => ({ role })),
			}) as const satisfies VideoComposerRow,
	),
);

export const seedance2TextComposers = seedance2FrameModels.map((model) => {
	const standard = model === "seedance-2";
	const tiers = standard ? ["480p", "720p", "1080p"] : ["480p", "720p"];
	const ratios = standard ? seedance2Ratios : [...seedance2Ratios, "adaptive"];
	const grid = rectangular({ resolution: tiers, aspect_ratio: ratios });
	return {
		...mini,
		key: { ...mini.key, model },
		fields: [
			...miniFields.map((field) => {
				if (field.wire === "duration")
					return standard
						? { ...field, preselect: 5 }
						: ({
								wire: "duration",
								kind: "enum",
								values: [-1, ...Array.from({ length: 12 }, (_, i) => i + 4)],
								preselect: 5,
							} as const);
				if (field.wire === "resolution" && standard)
					return {
						...field,
						values: tiers,
						preselect: "1080p",
						verified: { "1080p": { aspect_ratio: standardHdRatios } },
					};
				return field.wire === "aspect_ratio" ? { ...field, values: ratios } : field;
			}),
			webSearch,
		],
		cells: {
			fields: grid.fields,
			offered: grid.offered.filter((cell) =>
				seedance2TextSize(model, cell.resolution, cell.aspect_ratio),
			),
		},
	} as const satisfies VideoComposerRow;
});

const textKey = (model: string) => ({ ...mini.key, model, operation: "text-to-video" }) as const;
// No G11a page states a prompt limit (question 10): Siluet's 4,000-byte envelope applies.
const envelopePrompt = mini.prompt;

const flashResolutions = ["480p", "720p"] as const;

/**
 * Seedance 2.5 flash text-to-video (G11a admission review): the Seedance wire, both tiers, the six
 * fixed ratios and Adaptive. Only text offers Smart alongside 4–30 seconds. The page defaults to
 * 5 s with audio on (58, 98). Always send the watermark flag, which defaults to `false`.
 */
const flash = {
	key: textKey("seedance-2-5-flash"),
	prompt: envelopePrompt,
	fields: [
		{ wire: "resolution", kind: "enum", values: flashResolutions, preselect: "720p" },
		{ ...miniFields[2], values: [...seedance2Ratios, "adaptive"] },
		{ wire: "generate_audio", kind: "boolean", preselect: true },
		{ wire: "seed", kind: "integer", optional: true, ...miniSeedLimits },
		{ wire: "watermark", kind: "boolean", preselect: false },
	],
	combinations: [],
} as const satisfies VideoComposerRow;

// Flash generation lines 62–76. Adaptive is mandatory, not a selectable shape.
// The guide makes no promise that the clip follows the starting frame.
export const flashFrameComposers = frameOperations.map(
	(operation) =>
		({
			...flash,
			key: { ...flash.key, operation },
			fields: [
				{ wire: "duration", kind: "integer", min: 4, max: 30, preselect: 5 },
				...flash.fields.filter((field) => field.wire !== "aspect_ratio"),
			],
			frames: operationRoles[operation].map((role) => ({ role })),
			cells: rectangular({ resolution: flashResolutions }),
		}) as const satisfies VideoComposerRow,
);

/** The Ext wire (G11a admission review): `seconds` and a ratio in `size` at a fixed 720p. */
const ext = (model: string, maxSeconds: number, ratios: readonly string[], preselect: number) =>
	({
		key: textKey(model),
		prompt: envelopePrompt,
		fields: [
			{ wire: "seconds", kind: "integer", min: 4, max: maxSeconds, preselect },
			{ wire: "size", kind: "enum", values: ratios, preselect: "16:9" },
		],
		combinations: [],
	}) as const satisfies VideoComposerRow;

// Wan 2.6's stated output dimensions for the size-only wire (74–90).
export const wan26Sizes = [
	"1280*720",
	"720*1280",
	"960*960",
	"1088*832",
	"832*1088",
	"1920*1080",
	"1080*1920",
	"1440*1440",
	"1632*1248",
	"1248*1632",
] as const;
export const wan26TextKey = textKey("wan2.6");

const wan26Settings = [
	{ wire: "audio", kind: "boolean", preselect: true },
	{ wire: "watermark", kind: "boolean", preselect: false },
	{ wire: "prompt_extend", kind: "boolean", preselect: true },
	{ wire: "seed", kind: "integer", optional: true },
	{
		wire: "metadata.negative_prompt",
		kind: "free-text",
		optional: true,
		maxLength: 500,
		maxBytes: 2000,
		omitted: "Up to 500 characters. Leave empty to omit.",
	},
	{
		wire: "metadata.template",
		kind: "free-text",
		optional: true,
		maxBytes: 4000,
		omitted:
			"Leave empty to omit. ToAPIs lists no template names. Siluet allows up to 4,000 UTF-8 bytes.",
	},
] as const;

const wan26 = {
	key: wan26TextKey,
	prompt: { min: 1, max: 1500, maxBytes: 6000, documented: true },
	fields: [
		{ wire: "duration", kind: "integer", min: 2, max: 15, preselect: 5 },
		{ wire: "size", kind: "enum", values: wan26Sizes, preselect: "1920*1080" },
		...wan26Settings,
		{
			wire: "metadata.shot_type",
			kind: "enum",
			values: ["single", "multi"],
			optional: true,
			omitted: "ToAPIs does not state a default",
		},
	],
	combinations: [],
} as const satisfies VideoComposerRow;

// Image mode uses resolution and optional aspect_ratio. The separate size wire is text-only here.
export const wan26Frame = {
	key: { ...wan26TextKey, operation: "first-frame-to-video" },
	prompt: { ...wan26.prompt, optional: true },
	fields: [
		wan26.fields[0],
		{ wire: "resolution", kind: "enum", values: ["720p", "1080p"], preselect: "1080p" },
		{
			wire: "aspect_ratio",
			kind: "enum",
			values: ["16:9", "9:16", "1:1", "4:3", "3:4"],
			optional: true,
		},
		...wan26Settings,
	],
	combinations: [],
	frames: [{ role: "start" }],
} as const satisfies VideoComposerRow;

/** Wan 3.0's explicit ratios (71–79) and tiers (87); `adaptive`, the page default (69), is held. */
const wanRatios = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;
const wanTiers = ["480p", "720p", "1080p"] as const;
const wanHeld = [
	{
		cell: { resolution: "1080p", ratio: "21:9" },
		state: "pending" as const,
		reason: "1080p × 21:9: 2,520 × 1,080 by label, over Gallery's video frame limits",
		envelope: true as const,
	},
];
const wanCells = {
	fields: ["resolution", "ratio"],
	offered: wanTiers.flatMap((resolution) =>
		wanRatios
			.filter(
				(ratio) =>
					!wanHeld.some(({ cell }) => cell.resolution === resolution && cell.ratio === ratio),
			)
			.map((ratio) => ({ resolution, ratio })),
	),
	held: wanHeld,
};

/**
 * Wan 3.0 text-to-video on the `ratio` wire (G11a Wan 3.0 amendment). Both IDs share one schema
 * (15, 53) and start at 1080p 16:9 (G16). The 480p samples establish no rounding rule for
 * other tiers. The page defaults are 5 s (63), audio on, watermark off and prompt rewriting
 * on (91, 97, 103), each always sent. The seed is a JSON safe integer (109–111, question 11).
 */
const wan = (model: string) =>
	({
		key: textKey(model),
		prompt: envelopePrompt,
		fields: [
			{ wire: "duration", kind: "integer", min: 2, max: 30, preselect: 5 },
			{ wire: "resolution", kind: "enum", values: wanTiers, preselect: "1080p" },
			{ wire: "ratio", kind: "enum", values: wanRatios, preselect: "16:9" },
			{ wire: "audio", kind: "boolean", preselect: true },
			{ wire: "watermark", kind: "boolean", preselect: false },
			{ wire: "prompt_extend", kind: "boolean", preselect: true },
			// Any JSON safe integer: validation refuses anything else, and the page states no bounds.
			{ wire: "seed", kind: "integer", optional: true },
			// Wan 3.0 generation, lines 147–155. Siluet limits this independent text input.
			{
				wire: "metadata.negative_prompt",
				kind: "free-text",
				optional: true,
				maxBytes: videoPromptBytes,
				omitted:
					"Leave empty to omit. ToAPIs does not state a default. Siluet allows 4,000 UTF-8 bytes.",
			},
		],
		combinations: [],
		cells: wanCells,
	}) as const satisfies VideoComposerRow;

/**
 * The cells of a tier × ratio key on the `aspect_ratio` wire, holding those listed. Each held cell
 * is pending with the envelope because its label frame is over Gallery's limits.
 */
const aspectCells = (
	tiers: readonly string[],
	ratios: readonly string[],
	held: readonly { tier: string; ratio: string; reason: string }[],
	tierWire = "resolution",
) => ({
	fields: [tierWire, "aspect_ratio"],
	offered: tiers.flatMap((tier) =>
		ratios
			.filter((ratio) => !held.some((cell) => cell.tier === tier && cell.ratio === ratio))
			.map((aspect_ratio) => ({ [tierWire]: tier, aspect_ratio })),
	),
	held: held.map(({ tier, ratio, reason }) => ({
		cell: { [tierWire]: tier, aspect_ratio: ratio },
		state: "pending" as const,
		reason: `${tier} × ${ratio}: ${reason}`,
		envelope: true as const,
	})),
});
const overLabel = (tier: string, ratio: string, frame: string) => ({
	tier,
	ratio,
	reason: `${frame} by label, over Gallery's video frame limits`,
});

/**
 * Grok Video 1.5 text-to-video (rule 3): the page's three tiers (84) and eight ratios (90), 1–15 s
 * from its 8 s default (76–78), with `video_generation_mode: "text_to_video"` fixed (50–52). Only
 * 1080p at 21:9 is over Gallery's limits by label; its check measured 848 × 480 at 480p 16:9, within
 * the label reading, so 1080p at 16:9 starts the composer (G16).
 */
const grokRatios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"] as const;
const grokTiers = ["480p", "720p", "1080p"] as const;
const grok = {
	key: textKey("grok-video-1.5"),
	prompt: envelopePrompt,
	fields: [
		{ wire: "duration", kind: "integer", min: 1, max: 15, preselect: 8 },
		{ wire: "resolution", kind: "enum", values: grokTiers, preselect: "1080p" },
		{ wire: "aspect_ratio", kind: "enum", values: grokRatios, preselect: "16:9" },
	],
	combinations: [],
	cells: aspectCells(grokTiers, grokRatios, [overLabel("1080p", "21:9", "2,520 × 1,080")]),
} as const satisfies VideoComposerRow;

/**
 * The MiniMax H3 family's text-to-video (rule 3), one page for four IDs: each sends `duration`,
 * `resolution`, `aspect_ratio` and `watermark` (default `false`, 150), and H3, Highspeed and Lite an
 * optional `seed` with no stated bounds (156). The prompt is up to 7,000 characters (46), and text
 * mode takes the six explicit ratios, never `adaptive` (71–73). Each ID's tiers and durations are
 * its own (14, 52, 58–63); each starts on its largest admitted tier at 16:9 (G16).
 */
const h3Ratios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
const h3Prompt = { min: 1, max: 7000, maxBytes: 28_000, documented: true } as const;
const h3 = (
	model: string,
	tiers: readonly string[],
	minSeconds: number,
	{ cells }: { cells?: OfferedCells } = {},
) =>
	({
		key: textKey(model),
		prompt: h3Prompt,
		fields: [
			{ wire: "duration", kind: "integer", min: minSeconds, max: 15, preselect: 5 },
			{ wire: "resolution", kind: "enum", values: tiers, preselect: tiers.at(-1) },
			{ wire: "aspect_ratio", kind: "enum", values: h3Ratios, preselect: "16:9" },
			{ wire: "watermark", kind: "boolean", preselect: false },
			...(model === "MiniMax-H3-Max"
				? [promptExpansion]
				: [{ wire: "seed", kind: "integer", optional: true } as const]),
		],
		// Max refuses a watermark at 1080P (62, 152).
		combinations:
			model === "MiniMax-H3-Max"
				? [{ when: { resolution: "1080P" }, refuses: { watermark: [true] } }]
				: [],
		...(cells && { cells }),
	}) satisfies VideoComposerRow;
// `2K` names no frame Siluet can read (`tierHeight`), so H3 offers only 768p; its 2K cells are held.
const h3Standard = h3("MiniMax-H3", ["768p"], 4, {
	cells: {
		...aspectCells(["768p"], h3Ratios, []),
		held: h3Ratios.map((aspect_ratio) => ({
			cell: { resolution: "2K", aspect_ratio },
			state: "unknown" as const,
			reason: `2K × ${aspect_ratio}: 2K has no label reading, and ToAPIs states no 2K frame`,
			question: 11,
		})),
	},
});
const h3MaxTiers = ["480P", "768P", "1080P"] as const;
const h3Max = h3("MiniMax-H3-Max", h3MaxTiers, 5, {
	cells: aspectCells(h3MaxTiers, h3Ratios, [overLabel("1080P", "21:9", "2,520 × 1,080")]),
});

/**
 * HappyHorse 1.1 text-to-video (rule 3), with `action: "text-to-video"` fixed: the two tiers (103–
 * 105) and nine ratios (113–122), 3–15 s from its 5 s default (93–95), the watermark (default
 * `false`, 132–134) and an optional seed. Only explicit zero uses `metadata.seed` (128).
 * Positive seeds use the top-level field. The prompt is up to 5,000 characters and cannot
 * contain `<|` or `|>` (51). 1080P at 21:9 and 9:21 is over Gallery's limits by label; its check
 * measured 1280 × 720 at 720P 16:9, the label reading, so 1080P at 16:9 starts the composer (G16).
 */
const happyhorseTiers = ["720P", "1080P"] as const;
const happyhorseRatios = [
	"16:9",
	"9:16",
	"1:1",
	"4:3",
	"3:4",
	"4:5",
	"5:4",
	"9:21",
	"21:9",
] as const;
const happyhorse = {
	key: textKey("happyhorse-1.1"),
	prompt: { min: 1, max: 5000, maxBytes: 20_000, documented: true, refuses: ["<|", "|>"] },
	fields: [
		{ wire: "duration", kind: "integer", min: 3, max: 15, preselect: 5 },
		{ wire: "resolution", kind: "enum", values: happyhorseTiers, preselect: "1080P" },
		{ wire: "aspect_ratio", kind: "enum", values: happyhorseRatios, preselect: "16:9" },
		{ wire: "seed", kind: "integer", optional: true, min: 0, max: 2_147_483_647 },
		{ wire: "watermark", kind: "boolean", preselect: false },
	],
	combinations: [],
	cells: aspectCells(happyhorseTiers, happyhorseRatios, [
		overLabel("1080P", "9:21", "1,080 × 2,520"),
		overLabel("1080P", "21:9", "2,520 × 1,080"),
	]),
} as const satisfies VideoComposerRow;

/**
 * Gemini Omni Flash Official text-to-video (rule 3): 3–10 s (51), 16:9 or 9:16 (55–60), and 720p
 * alone (62–69), which the server fixes. The page states no default duration: omitted, the model
 * chooses about 10 s (51), so the composer starts on 10 s and always sends it.
 */
const geminiRatios = ["16:9", "9:16"] as const;
const sampling = [
	{
		wire: "metadata.temperature",
		kind: "number",
		min: 0,
		max: 2,
		optional: true,
		omitted: "default unknown",
	},
	{
		wire: "metadata.topP",
		kind: "number",
		min: 0,
		max: 1,
		optional: true,
		omitted: "default unknown",
	},
] as const;
const geminiOmni = {
	key: textKey("gemini-omni-flash-preview-official"),
	prompt: envelopePrompt,
	fields: [
		{ wire: "duration", kind: "integer", min: 3, max: 10, preselect: 10 },
		{ wire: "aspect_ratio", kind: "enum", values: geminiRatios, preselect: "16:9" },
		...sampling,
	],
	combinations: [],
} as const satisfies VideoComposerRow;
/**
 * Gemini Omni 1.1 Flash Official text-to-video (rule 3): 3–10 s from 6 s (46–48), 16:9 or 9:16
 * (52–57) and four tiers (63–70). 4K is over Gallery's limits by label; its check measured 640 × 360
 * at 360p 16:9, the label reading, so 1080p at 16:9 starts the composer (G16).
 */
const geminiOmni11Tiers = ["360p", "720p", "1080p", "4K"] as const;
const geminiOmni11 = {
	key: textKey("gemini-omni-1.1-flash-preview-official"),
	prompt: envelopePrompt,
	fields: [
		{ wire: "duration", kind: "integer", min: 3, max: 10, preselect: 6 },
		{ wire: "resolution", kind: "enum", values: geminiOmni11Tiers, preselect: "1080p" },
		{ wire: "aspect_ratio", kind: "enum", values: geminiRatios, preselect: "16:9" },
		...sampling,
	],
	combinations: [],
	cells: aspectCells(geminiOmni11Tiers, geminiRatios, [
		overLabel("4K", "16:9", "3,840 × 2,160"),
		overLabel("4K", "9:16", "2,160 × 3,840"),
	]),
} as const satisfies VideoComposerRow;

/**
 * Vidu Q3 Pro and Turbo text-to-video (rule 5, batch 2): one page for both IDs, 1–16 s from 5 s
 * (51–58), 540p to 1080p (60–68) and the audio switch, on by default (93–97). The prompt is up to
 * 5,000 characters (45); the seed has no stated bounds (101–103). The five common ratios (70–78)
 * apply to all three text tiers. Send the selection explicitly, starting at 1080p 16:9 (G16).
 */
const viduTiers = ["540p", "720p", "1080p"] as const;
const viduRatios = ["16:9", "9:16", "4:3", "3:4", "1:1"] as const;
const vidu = (model: string) =>
	({
		key: textKey(model),
		prompt: { min: 1, max: 5000, maxBytes: 20_000, documented: true },
		fields: [
			{ wire: "duration", kind: "integer", min: 1, max: 16, preselect: 5 },
			{ wire: "resolution", kind: "enum", values: viduTiers, preselect: "1080p" },
			{ wire: "aspect_ratio", kind: "enum", values: viduRatios, preselect: "16:9" },
			{ wire: "audio", kind: "boolean", preselect: true },
			{ wire: "seed", kind: "integer", optional: true },
			// Generation 105–107, 136–140. Send explicit auto separately from omission.
			{
				wire: "metadata.movement_amplitude",
				kind: "enum",
				values: viduMovement,
				optional: true,
				omitted: "provider default auto",
			},
			// Generation 93–99, 150–157. Siluet refuses ineffective choices.
			{
				wire: "metadata.audio_type",
				kind: "enum",
				values: viduAudioTypes,
				optional: true,
				omitted: "provider default all",
			},
		],
		combinations: [{ when: { audio: false }, refuses: { "metadata.audio_type": [{ any: true }] } }],
		cells: aspectCells(viduTiers, viduRatios, []),
	}) as const satisfies VideoComposerRow;

// G11b, generation 70–87 and 179–180. Both frame modes request the named
// ratio. The input may set the shape, so the G8 tier hold covers every ratio.
const frameTiers = ["540p", "720p"] as const;
export const viduFrameComposers = viduModels.flatMap((model) =>
	frameOperations.map((operation) => {
		const text = vidu(model);
		return {
			...text,
			key: { ...text.key, model, operation },
			fields: text.fields.map((field) =>
				field.wire === "resolution"
					? { ...field, values: frameTiers, preselect: "720p" as const }
					: field,
			),
			frames: operationRoles[operation].map((role) => ({ role })),
			cells: {
				...rectangular({ resolution: frameTiers, aspect_ratio: viduRatios }),
				held: viduRatios.map((aspect_ratio) => ({
					cell: { resolution: "1080p", aspect_ratio },
					state: "pending" as const,
					envelope: true as const,
					reason: "1080p has no qualified starting-frame range covering 2:5 to 5:2.",
				})),
			},
		} as const satisfies VideoComposerRow;
	}),
);
const klingRatios = ["16:9", "9:16", "1:1"] as const;
const klingModes = ["std", "pro", "4k"] as const;

/**
 * Legacy Kling's `mode` wire (rule 6, batch 2): `std` makes 720P and `pro` 1080P. The prompt is up
 * to 2,500 characters; the page states no watermark default, so the composer sends it from off.
 */
const klingPrompt = { min: 1, max: 2500, maxBytes: 10_000, documented: true } as const;
const klingWatermark = { wire: "watermark", kind: "boolean", preselect: false } as const;
/**
 * Kling v3 text-to-video: 3–15 s from 5 s (60–66), `std`, `pro` and `4k` modes (50–58) and the
 * three text ratios (68–72), with the audio switch off by default (119–123). 4k is held over the
 * caps; its check measured 1280 × 720 at std 16:9, the label reading, so it starts at pro 16:9.
 */
const klingV3Base = {
	prompt: klingPrompt,
	fields: [
		{ wire: "duration", kind: "integer", min: 3, max: 15, preselect: 5 },
		{ wire: "mode", kind: "enum", values: klingModes, preselect: "pro" },
		{ wire: "aspect_ratio", kind: "enum", values: klingRatios, preselect: "16:9" },
		{ wire: "audio", kind: "boolean", preselect: false },
		klingWatermark,
	],
	combinations: [],
	cells: aspectCells(
		klingModes,
		klingRatios,
		[
			overLabel("4k", "16:9", "3,840 × 2,160"),
			overLabel("4k", "9:16", "2,160 × 3,840"),
			overLabel("4k", "1:1", "2,160 × 2,160"),
		],
		"mode",
	),
} as const;
const klingV3 = {
	...klingV3Base,
	key: textKey("kling-v3"),
	fields: [...klingV3Base.fields, adherence, klingNegative],
} as const satisfies VideoComposerRow;
/**
 * Kling v2.6 text-to-video: 5 or 10 s (59–65), `std` and `pro` (46–53) and the three text ratios
 * (67–71). Audio needs `pro`: on `std` ToAPIs upgrades the clip to 1080P (14, 57, 116), so the
 * composer refuses it there.
 */
const klingV26 = {
	key: textKey("kling-v2-6"),
	prompt: klingPrompt,
	fields: [
		{ wire: "duration", kind: "enum", values: [5, 10], preselect: 5 },
		{ wire: "mode", kind: "enum", values: ["std", "pro"], preselect: "pro" },
		{ wire: "aspect_ratio", kind: "enum", values: klingRatios, preselect: "16:9" },
		{ wire: "audio", kind: "boolean", preselect: false },
		klingWatermark,
		adherence,
		klingNegative,
	],
	combinations: [{ when: { mode: "std" }, refuses: { audio: [true] } }],
} as const satisfies VideoComposerRow;
/**
 * Kling 3.0 Turbo text-to-video: 3–15 s from 5 s (66–72), 720p or 1080p (56–64), the three text
 * ratios (74–83) and the watermark, off by default (85–89). The prompt's model limit is 3,072
 * characters (42). The page rejects `audio` (17), so the composer has no audio switch.
 */
const kling30Turbo = {
	key: textKey("kling-3.0-turbo"),
	prompt: { min: 1, max: 3072, maxBytes: 12_288, documented: true },
	fields: [
		{ wire: "duration", kind: "integer", min: 3, max: 15, preselect: 5 },
		{ wire: "resolution", kind: "enum", values: ["720p", "1080p"], preselect: "1080p" },
		{ wire: "aspect_ratio", kind: "enum", values: klingRatios, preselect: "16:9" },
		klingWatermark,
	],
	combinations: [],
} as const satisfies VideoComposerRow;
/**
 * Kling v3 Omni text-to-video (rule 5): Kling v3's modes and durations (56–70) and audio switch
 * (82–86). The page lists the same three ratios and asks for an explicit choice (72–80).
 * Both rows hold 4k over Gallery's limits.
 */
const klingV3Omni = {
	...klingV3Base,
	key: textKey("kling-v3-omni"),
	fields: [...klingV3Base.fields, klingNegative],
} as const satisfies VideoComposerRow;

/**
 * Kling 4.0 text-to-video (rule 7): `resolution` and the explicit `dynamic_range: "sdr"` in place
 * of legacy Kling's `mode` and `audio`, which the endpoint refuses (92). 3–30 s from 5 s (37–39),
 * 720p, 1080p and 4k (43–45) and four explicit ratios beside `auto` (55). The prompt takes up to
 * 8,000 characters (33); the page states no watermark default. 1080p at 21:9 and every 4k cell are
 * over Gallery's limits by label; its check measured 1280 × 720 at 720p 16:9, the label reading,
 * so the composer starts at 1080p 16:9 (G16).
 */
const kling4Ratios = ["16:9", "9:16", "1:1", "21:9"] as const;
const kling4Prompt = { min: 1, max: 8000, maxBytes: 32_000, documented: true } as const;
const kling4Tiers = ["720p", "1080p", "4k"] as const;
const kling4 = {
	key: textKey("kling-4.0"),
	prompt: kling4Prompt,
	fields: [
		{ wire: "duration", kind: "integer", min: 3, max: 30, preselect: 5 },
		{ wire: "resolution", kind: "enum", values: kling4Tiers, preselect: "1080p" },
		{ wire: "aspect_ratio", kind: "enum", values: kling4Ratios, preselect: "16:9" },
		klingWatermark,
	],
	combinations: [],
	cells: aspectCells(kling4Tiers, kling4Ratios, [
		overLabel("1080p", "21:9", "2,520 × 1,080"),
		overLabel("4k", "16:9", "3,840 × 2,160"),
		overLabel("4k", "9:16", "2,160 × 3,840"),
		overLabel("4k", "1:1", "2,160 × 2,160"),
		overLabel("4k", "21:9", "5,040 × 2,160"),
	]),
} as const satisfies VideoComposerRow;
/**
 * Kling 4.0 Flash text-to-video (rule 7): 720p and SDR alone, which the row sends (45, 51), so the
 * composer offers 3–20 s from 5 s (37–39), the four explicit ratios and the watermark.
 */
const kling4Flash = {
	key: textKey("kling-4.0-flash"),
	prompt: kling4Prompt,
	fields: [
		{ wire: "duration", kind: "integer", min: 3, max: 20, preselect: 5 },
		{ wire: "aspect_ratio", kind: "enum", values: kling4Ratios, preselect: "16:9" },
		klingWatermark,
	],
	combinations: [],
} as const satisfies VideoComposerRow;

// Omni frames use explicit video ratios, independently of the shape of either image.
export const klingOmniFrames = (
	["first-frame-to-video", "first-and-last-frame-to-video"] as const
).map(
	(operation) =>
		({
			...klingV3Omni,
			key: { ...klingV3Omni.key, operation },
			frames:
				operation === "first-frame-to-video"
					? [{ role: "start" }]
					: [{ role: "start" }, { role: "end" }],
		}) as const satisfies VideoComposerRow,
);

// Omni generation 41–50 and 194–200 number images in prompt order.
export const klingOmniReference = {
	...klingV3Omni,
	key: { ...klingV3Omni.key, operation: "image-reference-to-video" },
	references: {
		min: 1,
		max: klingOmniReferenceLimit,
		order: { promised: true },
		hint: { template: "<<<image_{n}>>>", first: 1 },
	},
} as const satisfies VideoComposerRow;

// Both Kling 4.0 generation guides (33, 59) assign image numbers in array order.
export const kling4ReferenceRows = [kling4, kling4Flash].map(
	(row) =>
		({
			...row,
			key: { ...row.key, operation: "image-reference-to-video" },
			references: {
				min: 1,
				max: kling4ReferenceLimit,
				order: { promised: true },
				hint: { template: "@image_{n}", first: 1 },
			},
		}) as const satisfies VideoComposerRow,
);

export const klingFlashFrame = {
	key: { ...kling4Flash.key, operation: "first-frame-to-video" },
	prompt: kling4Prompt,
	fields: [kling4Flash.fields[0], klingWatermark],
	frames: [{ role: "start" }],
	following: true,
	combinations: [],
} as const satisfies VideoComposerRow;

export const flashTextKey = flash.key;
export const extTextKey = textKey("seedance-2-ext");
export const ext25TextKey = textKey("seedance-2.5-ext");
export const wanTextKey = textKey("wan3.0-video");
export const wanPrimeTextKey = textKey("wan3.0-video-prime");
export const grokTextKey = grok.key;
export const h3TextKey = h3Standard.key;
export const h3MaxTextKey = h3Max.key;
export const happyhorseTextKey = happyhorse.key;
// HappyHorse generation 67–73 and 111. Only this additional mode uses the text ratio grid.
export const happyHorseReferences = {
	...happyhorse,
	key: happyHorseReferenceKey,
	cells: aspectCells(
		happyhorseTiers,
		happyhorseRatios,
		["9:21", "21:9"].map((ratio) => ({
			tier: "1080P",
			ratio,
			reason: "exceeds Gallery’s ordinary 1,920 px edge limit under G11a check 8",
		})),
	),
	references: toapisImageLinks,
} as const satisfies VideoComposerRow;
// Only the starting-frame action takes an optional prompt and ignores ratio (53, 111).
const [horseDuration, horseResolution, , horseSeed, horseWatermark] = happyhorse.fields;
export const happyHorseFrame = {
	key: happyHorseFrameKey,
	prompt: { ...happyhorse.prompt, optional: true },
	fields: [horseDuration, horseResolution, horseSeed, horseWatermark],
	frames: [{ role: "start" }],
	combinations: [],
} as const satisfies VideoComposerRow;
// Grok generation 68–90. Reference mode excludes 1080p and 21:9.
export const grokReferences = {
	key: { ...grok.key, operation: "image-reference-to-video" },
	prompt: grok.prompt,
	fields: [
		grok.fields[0],
		{ ...grok.fields[1], values: grokTiers.filter((tier) => tier !== "1080p"), preselect: "720p" },
		{ ...grok.fields[2], values: grokRatios.filter((ratio) => ratio !== "21:9") },
	],
	combinations: [],
	references: { min: 1, max: grokReferenceLimit, order: { caveat: true } },
} as const satisfies VideoComposerRow;

// Grok’s examples use the same video tiers and ratios with one or both frames.
export const grokFrames = (["first-frame-to-video", "first-and-last-frame-to-video"] as const).map(
	(operation) =>
		({
			...grok,
			key: { ...grok.key, operation },
			frames:
				operation === "first-frame-to-video"
					? [{ role: "start" }]
					: [{ role: "start" }, { role: "end" }],
		}) as const satisfies VideoComposerRow,
);

export const geminiOmniFrames = [geminiOmni, geminiOmni11].map(
	(row) =>
		({
			...row,
			key: { ...row.key, operation: "first-frame-to-video" },
			frames: [{ role: "start" }],
		}) as const satisfies VideoComposerRow,
);
export const geminiOmniTextKey = geminiOmni.key;
export const geminiOmni11TextKey = geminiOmni11.key;
export const klingV3TextKey = klingV3.key;

// G11b, generation lines 49–53, 65–83 and 109–116. Media makes the prompt optional.
// No input-following shape at 1080p clears Gallery’s bounds.
export const wanFrameComposers = [wanTextKey, wanPrimeTextKey].flatMap(({ model }) => {
	const base = wan(model);
	const [duration, resolution, ratio, ...options] = base.fields;
	return frameOperations.map(
		(operation) =>
			({
				...base,
				key: { ...base.key, operation },
				prompt: { ...base.prompt, optional: true },
				frames: operationRoles[operation].map((role) => ({ role })),
				fields: [
					duration,
					{ ...resolution, values: ["480p", "720p"], preselect: "720p" },
					ratio,
					...options,
				],
				cells: {
					fields: wanCells.fields,
					offered: wanCells.offered.filter((cell) => cell.resolution !== "1080p"),
					held: wanRatios.map((ratio) => ({
						cell: { resolution: "1080p", ratio },
						state: "pending",
						envelope: true,
						reason: "The output may follow the starting frame and exceed Gallery’s video limits.",
					})),
				},
			}) as const satisfies VideoComposerRow,
	);
});

const extTextRows = [
	// The same six ratios as Mini (46), 4–15 s from 5 s (38–40).
	ext(extTextKey.model, 15, ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"], 5),
	// Five ratios (50), 4–30 s from 4 s (38–40); the 15 s refusal applies only with media (44).
	ext(ext25TextKey.model, 30, ["16:9", "9:16", "4:3", "3:4", "1:1"], 4),
] as const;
export const extReferenceRows = extTextRows.map(
	(row) =>
		({
			...row,
			key: { ...row.key, operation: "image-reference-to-video" },
			references: {
				min: 1,
				max: extReferenceLimit(row.key.model),
				httpsOnly: true,
				order: { caveat: true },
			},
		}) as const satisfies VideoComposerRow,
);

// Seedance 2.5 Ext's clips and sounds beside optional images. Their limits come with the page.
export const extMixedComposer = {
	...extTextRows[1],
	key: { ...ext25TextKey, operation: "multimodal-reference-to-video" },
	references: {
		min: 0,
		max: extReferenceLimit(ext25TextKey.model),
		httpsOnly: true,
		order: { caveat: true },
	},
} as const satisfies VideoComposerRow;

export const toapisBaseVideoRows = [
	{ ...mini, fields: [...mini.fields, webSearch] },
	...miniFrames,
	...miniReferences,
	{
		...flash,
		fields: [
			{
				wire: "duration",
				kind: "enum",
				values: [-1, ...Array.from({ length: 27 }, (_, i) => i + 4)],
				preselect: 5,
			},
			...flash.fields,
			webSearch,
		],
	},
	...extTextRows,
	wan26,
	wan(wanTextKey.model),
	wan(wanPrimeTextKey.model),
	...wanFrameComposers,
	grok,
	h3Standard,
	h3("MiniMax-H3-Highspeed", ["480P", "768P"], 4),
	h3("MiniMax-H3-Lite", ["480P", "768P"], 4),
	h3Max,
	...hailuoTextRows,
	happyhorse,
	geminiOmni,
	geminiOmni11,
	vidu("viduq3-pro"),
	vidu("viduq3-turbo"),
	klingV3,
	klingV26,
	kling30Turbo,
	klingV3Omni,
	kling4,
	kling4Flash,
] as const satisfies readonly VideoComposerRow[];

export const toapisVideoRows = [
	...toapisBaseVideoRows,
	...klingFrameComposers,
	...viduFrameComposers,
	...flashFrameComposers,
	...seedance2TextComposers,
	...seedance2FrameComposers,
	...hailuoFrameRows,
	...h3FrameComposers,
	...happyWanComposers,
	...magiComposers,
	happyHorseReferences,
	happyHorseFrame,
	...geminiOmniFrames,
	...grokFrames,
	grokReferences,
	...extReferenceRows,
	extMixedComposer,
	klingFlashFrame,
	...kling4ReferenceRows,
	...klingOmniFrames,
	klingOmniReference,
	wan26Frame,
] as const;
