import { frameOperations, operationRoles } from "./frame-roles";
import type { VideoComposerRow } from "./queue-row";

const miniFields = [
	{ wire: "duration", kind: "integer", min: 4, max: 15, preselect: 10 },
	{ wire: "resolution", kind: "enum", values: ["480p", "720p"], preselect: "720p" },
	{
		wire: "aspect_ratio",
		kind: "enum",
		values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
		preselect: "16:9",
	},
	{ wire: "generate_audio", kind: "boolean", preselect: true },
] as const;

const mini = {
	key: {
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	},
	prompt: { min: 1, max: 4000, maxBytes: 4000, documented: false },
	fields: miniFields,
	combinations: [],
} as const satisfies VideoComposerRow;

export const miniSeedLimits = { min: -1, max: 4_294_967_295 } as const;
export const miniVideoReferenceLimits = { min: 1, max: 3 } as const;

export const miniTextKey = mini.key;
export const miniLocalFrameKey = { ...mini.key, operation: "first-frame-to-video" } as const;
export const miniImageAudioKey = {
	...mini.key,
	operation: "multimodal-reference-to-video",
} as const;

/** Mini's documented fields, the full domain a narrowed row's coverage reads. */
export const miniDocumentedFields = miniFields;

// G11c's first image-and-audio cell: 720p at 16:9 only. Other cells stay pending.
const imageAudioFields = [
	miniFields[0],
	{ ...miniFields[1], values: ["720p"] },
	{ ...miniFields[2], values: ["16:9"] },
	miniFields[3],
] as const;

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
		fields: imageAudioFields,
		// One reference image, then one audio reference, in fixed slots.
		references: { min: 2, max: 2, media: ["image", "audio"] },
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

const textKey = (model: string) => ({ ...mini.key, model, operation: "text-to-video" }) as const;
// No G11a page states a prompt limit (question 10): Siluet's 4,000-byte envelope applies.
const envelopePrompt = mini.prompt;

/**
 * Seedance 2.5 flash text-to-video (G11a admission review): the Seedance wire, both tiers, the six
 * explicit ratios and 4–30 seconds; `adaptive` and `-1` stay held. The page's default duration is
 * 5 s and audio is on (58, 98); the watermark is always sent from its documented default `false`.
 */
const flash = {
	key: textKey("seedance-2-5-flash"),
	prompt: envelopePrompt,
	fields: [
		{ wire: "duration", kind: "integer", min: 4, max: 30, preselect: 5 },
		{ wire: "resolution", kind: "enum", values: ["480p", "720p"], preselect: "720p" },
		{ ...miniFields[2] },
		{ wire: "generate_audio", kind: "boolean", preselect: true },
		{ wire: "seed", kind: "integer", optional: true, ...miniSeedLimits },
		{ wire: "watermark", kind: "boolean", preselect: false },
	],
	combinations: [],
} as const satisfies VideoComposerRow;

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

/** Wan 3.0's explicit ratios (67–75) and tiers (83); `adaptive`, the page default (65), is held. */
const wanRatios = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;
const wanTiers = ["480p", "720p", "1080p"] as const;
const overCaps = (ratio: string, frame: string) => ({
	cell: { resolution: "1080p", ratio },
	state: "pending" as const,
	reason: `1080p × ${ratio}: ${frame} by label, over Gallery's video frame limits`,
	envelope: true as const,
});
// Each ID's paid check recorded an 854 × 480 frame at 480p 16:9, above the 853 × 480 label
// reading, so 1080p may round past 1,920 × 1,080 (Wan 3.0 amendment, *Frame*).
const frameReview = (ratio: string) => ({
	cell: { resolution: "1080p", ratio },
	state: "pending" as const,
	reason: `1080p × ${ratio}: the recorded 480p frame is 854 × 480, so this frame may exceed 1,920 × 1,080`,
	envelope: true as const,
});
const wanHeld = [overCaps("21:9", "2,520 × 1,080"), frameReview("16:9"), frameReview("9:16")];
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
 * (11, 49) and, from their own paid checks, the same held 1080p cells, so each starts on 1080p
 * 4:3, its largest admitted cell closest to 16:9 (G16). The page defaults are 5 s (59), audio on,
 * watermark off and prompt rewriting on (87, 93, 99), each always sent. The seed is a JSON safe
 * integer: the page states no bounds (105–107, question 11).
 */
const wan = (model: string) =>
	({
		key: textKey(model),
		prompt: envelopePrompt,
		fields: [
			{ wire: "duration", kind: "integer", min: 2, max: 30, preselect: 5 },
			{ wire: "resolution", kind: "enum", values: wanTiers, preselect: "1080p" },
			{ wire: "ratio", kind: "enum", values: wanRatios, preselect: "4:3" },
			{ wire: "audio", kind: "boolean", preselect: true },
			{ wire: "watermark", kind: "boolean", preselect: false },
			{ wire: "prompt_extend", kind: "boolean", preselect: true },
			// Any JSON safe integer: validation refuses anything else, and the page states no bounds.
			{ wire: "seed", kind: "integer", optional: true },
		],
		combinations: [],
		cells: wanCells,
	}) as const satisfies VideoComposerRow;

/**
 * The cells of a tier × ratio key on the `aspect_ratio` wire, holding those listed. Each held cell
 * is pending with the envelope: its label frame is over Gallery's limits, or its frame may be.
 */
const aspectCells = (
	tiers: readonly string[],
	ratios: readonly string[],
	held: readonly { tier: string; ratio: string; reason: string }[],
) => ({
	fields: ["resolution", "aspect_ratio"],
	offered: tiers.flatMap((resolution) =>
		ratios
			.filter((ratio) => !held.some((cell) => cell.tier === resolution && cell.ratio === ratio))
			.map((aspect_ratio) => ({ resolution, aspect_ratio })),
	),
	held: held.map(({ tier, ratio, reason }) => ({
		cell: { resolution: tier, aspect_ratio: ratio },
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

export const flashTextKey = flash.key;
export const extTextKey = textKey("seedance-2-ext");
export const ext25TextKey = textKey("seedance-2.5-ext");
export const wanTextKey = textKey("wan3.0-video");
export const wanPrimeTextKey = textKey("wan3.0-video-prime");
export const grokTextKey = grok.key;

export const toapisVideoRows = [
	{
		...mini,
		fields: [
			...miniFields,
			{ wire: "seed", kind: "integer", optional: true, ...miniSeedLimits },
			{ wire: "watermark", kind: "boolean", optional: true },
		],
	},
	...miniFrames,
	...miniReferences,
	flash,
	// The same six ratios as Mini (46), 4–15 s from 5 s (38–40).
	ext(extTextKey.model, 15, ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"], 5),
	// Five ratios (50), 4–30 s from 4 s (38–40); the 15 s refusal applies only with media (44).
	ext(ext25TextKey.model, 30, ["16:9", "9:16", "4:3", "3:4", "1:1"], 4),
	wan(wanTextKey.model),
	wan(wanPrimeTextKey.model),
	grok,
] as const satisfies readonly VideoComposerRow[];
