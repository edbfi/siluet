import { containerNoteProblem } from "../../src/lib/server/providers/toapis/container-notes";
import { countNoteProblem } from "../../src/lib/server/providers/toapis/count-notes";
import {
	measuredFlashEvidence,
	measuredFlashEvidenceProblem,
} from "../../src/lib/server/providers/toapis/flash-edit";
import { flashFrameEvidenceProblem } from "../../src/lib/server/providers/toapis/video/flash-frames";
import {
	grokFrameEvidenceProblem,
	grokReferenceEvidenceProblem,
} from "../../src/lib/server/providers/toapis/video/grok";
import { hailuoEvidenceProblem } from "../../src/lib/server/providers/toapis/video/hailuo";
import { happyHorseEvidenceProblem } from "../../src/lib/server/providers/toapis/video/happyhorse";
import { happyWanEvidenceProblem } from "../../src/lib/server/providers/toapis/video/happywan";
import { klingFrameEvidenceProblem } from "../../src/lib/server/providers/toapis/video/kling-frames";
import { klingOmniMediaEvidenceProblem } from "../../src/lib/server/providers/toapis/video/kling-omni-frames";
import { kling4MediaEvidenceProblem } from "../../src/lib/server/providers/toapis/video/kling4-media";
import { magiEvidenceProblem } from "../../src/lib/server/providers/toapis/video/magi";
import { h3EvidenceProblem } from "../../src/lib/server/providers/toapis/video/minimax-h3";
import { videoNumberProblem } from "../../src/lib/server/providers/toapis/video/numbers";
import { seedance2FrameEvidenceProblem } from "../../src/lib/server/providers/toapis/video/seedance-2-frames";
import {
	isDerivedSeedanceText,
	seedance2TextEvidenceProblem,
} from "../../src/lib/server/providers/toapis/video/seedance-2-text";
import { extEvidenceProblem } from "../../src/lib/server/providers/toapis/video/seedance-ext";
import { viduEvidenceProblem } from "../../src/lib/server/providers/toapis/video/vidu-frames";
import { wan26EvidenceProblem } from "../../src/lib/server/providers/toapis/video/wan26-frame";
import { toapisVideoDescriptorFor } from "../../src/lib/server/providers/toapis/video-rows";
import inventory from "../../src/lib/server/providers/toapis/video-rows-inventory.json";
import { videoStatusGuide } from "../../src/lib/server/providers/toapis/video-status-guide";
import {
	localFlashMp4Qualified,
	localMp4Qualified,
} from "../../src/lib/server/services/file-edit/mp4-qualification";
import { isFlashFrame } from "../../src/lib/shared/media-catalog/flash-frames";
import { isGeminiOmniFrame } from "../../src/lib/shared/media-catalog/gemini-omni";
import { isH3Frame } from "../../src/lib/shared/media-catalog/h3-frames";
import { isHailuoFrame } from "../../src/lib/shared/media-catalog/hailuo";
import {
	isHappyHorseFrame,
	isHappyHorseReference,
} from "../../src/lib/shared/media-catalog/happyhorse";
import { isHappyWanKey } from "../../src/lib/shared/media-catalog/happywan";
import { isToapisHappyWanReference } from "../../src/lib/shared/media-catalog/happywan-reference";
import { isLegacyKlingFrame } from "../../src/lib/shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../src/lib/shared/media-catalog/magi";
import type { QueueField, VideoQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import { flashEditOperation } from "../../src/lib/shared/media-catalog/registry";
import {
	isSeedance2Frame,
	isSeedance2Text,
} from "../../src/lib/shared/media-catalog/seedance-2-frames";
import {
	extMixedLimits,
	extReferenceLimit,
	isExtMedia,
	isExtMixed,
	isExtReference,
} from "../../src/lib/shared/media-catalog/seedance-ext";
import {
	seedance25Fields,
	seedance25Page,
} from "../../src/lib/shared/media-catalog/toapis/seedance-2-5";
import {
	isGrokFrame,
	isGrokReference,
} from "../../src/lib/shared/media-catalog/toapis-grok-frames";
import {
	isKlingOmniFrame,
	isKlingOmniMedia,
	isKlingOmniReference,
} from "../../src/lib/shared/media-catalog/toapis-kling-omni";
import {
	isKling4Media,
	isKling4Reference,
	isKlingFlashFrame,
	kling4ReferenceLimit,
} from "../../src/lib/shared/media-catalog/toapis-kling4";
import { seedanceMediaWires } from "../../src/lib/shared/media-catalog/toapis-mini";
import {
	miniDocumentedFields,
	toapisVideoRows,
	wan26Sizes,
} from "../../src/lib/shared/media-catalog/toapis-video-rows";
import { isWan26Frame, isWan26Generation } from "../../src/lib/shared/media-catalog/toapis-wan26";
import type { Key } from "./assignment";
import type { CoverageItem } from "./coverage/items";
import type { DerivedOption, DerivedRow } from "./derive";
import { descriptorOption } from "./toapis-derive";
import { offeredToapisVideo, type VerifiedOptions } from "./verified";

const rows: readonly VideoQueueRow[] = toapisVideoRows.flatMap(({ key }) => {
	// Keep a stale descriptor visible to D11 even after its Queue path closes.
	const row = toapisVideoDescriptorFor(key);
	return row ? [row] : [];
});

/**
 * A missing or stale count, recovery, framing or paid-container note closes its Queue path.
 */
const noteProblem = (row: (typeof rows)[number], statusGuide: string = videoStatusGuide.sha256) =>
	(isDerivedSeedanceText(row.key) ? seedance2TextEvidenceProblem(row, statusGuide) : null) ??
	(isExtMedia(row.key) ? extEvidenceProblem(row, statusGuide) : null) ??
	countNoteProblem(row, statusGuide) ??
	containerNoteProblem(row, statusGuide) ??
	(isFlashFrame(row.key) ? flashFrameEvidenceProblem(row, statusGuide) : null) ??
	(isSeedance2Frame(row.key) ? seedance2FrameEvidenceProblem(row, statusGuide) : null) ??
	(isGrokFrame(row.key) ? grokFrameEvidenceProblem(row) : null) ??
	(isGrokReference(row.key) ? grokReferenceEvidenceProblem(row) : null) ??
	hailuoEvidenceProblem(row, statusGuide) ??
	h3EvidenceProblem(row, statusGuide) ??
	videoNumberProblem(row) ??
	(isKling4Media(row.key) ? kling4MediaEvidenceProblem(row, statusGuide) : null) ??
	(isKlingOmniMedia(row.key) ? klingOmniMediaEvidenceProblem(row, statusGuide) : null) ??
	(isLegacyKlingFrame(row.key) ? klingFrameEvidenceProblem(row, statusGuide) : null) ??
	viduEvidenceProblem(row, statusGuide) ??
	(isWan26Generation(row.key) ? wan26EvidenceProblem(row, statusGuide) : null) ??
	(isHappyHorseFrame(row.key) || isHappyHorseReference(row.key)
		? happyHorseEvidenceProblem(row)
		: null) ??
	(isHappyWanKey(row.key) ? happyWanEvidenceProblem(row) : null) ??
	(isMagiKey(row.key) ? magiEvidenceProblem(row, statusGuide) : null);

/**
 * The Queue rows' composer choices, with the frame cells a row offers and holds. A row held by a
 * note is Review-only, so it has no covered path.
 */
const textAndReferenceOptions: readonly VerifiedOptions[] = rows
	.filter((row) => noteProblem(row) === null)
	.map((row) => ({
		key: row.key,
		offered: offeredToapisVideo(row),
		...(row.cells &&
			(row.key.operation === "text-to-video" ||
				isHailuoFrame(row.key) ||
				row.cells.held.length) && { cells: row.cells }),
	}));

/**
 * Seedance 2's documented options and held values, beside the exact Queue rows.
 * https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation
 */
const adaptive = {
	values: '"adaptive"',
	state: "unknown",
	reason: "the adaptive ratio has no documented output frame bound",
	question: 11,
} as const;

const autoDuration = {
	values: "-1, 0",
	state: "unknown",
	reason: "the sources disagree on Mini Auto support and give no actual output duration bound",
	question: 11,
} as const;

// Keep these obligations independent of the composer so a missing control stays visible.
const sharedOptions: DerivedOption[] = [
	{
		field: "return_last_frame",
		kind: "enum",
		domain: { values: [false, true] },
		default: { state: "resolved", value: false },
		held: {
			values: [true],
			slice: "G11a",
			reason: "Gallery cannot save the separate last-frame image",
			envelope: true,
		},
	},
	{
		field: "seed",
		kind: "integer",
		domain: { minimum: -1, maximum: 4_294_967_295 },
		default: { state: "unresolved", reason: "seed default is not documented" },
	},
	{
		field: "watermark",
		kind: "boolean",
		domain: { values: [false, true] },
		default: { state: "unresolved", reason: "the watermark default is not documented" },
	},
];

const textTools: DerivedOption = {
	field: "tools",
	kind: "enum",
	domain: { values: ["web_search"] },
	default: { state: "unresolved", reason: "optional tools may be omitted" },
};

// Each reference image, reference video or frame may carry a likeness group.
const likenessGroup: DerivedOption = {
	field: "real_avatar_group_id",
	kind: "free-text",
	domain: {},
	default: { state: "unresolved", reason: "optional likeness group may be omitted" },
};

/** A role array's documented count, one obligation per array. */
const roleCount = (wire: string, documentedMax: number | null): DerivedOption => ({
	field: wire,
	kind: "integer",
	domain: { minimum: 1, maximum: documentedMax ?? undefined },
	default: { state: "unresolved", reason: "a reference is required" },
});

/**
 * The reference arrays a row's coverage counts. A mixed row (G11c) keeps each documented array
 * visible, including the video combinations it does not send.
 */
function referenceCounts(row: (typeof rows)[number]): DerivedOption[] {
	const { references } = row;
	if (!references) return [];
	if (!references.media) return [roleCount(references.wire, references.documentedMax)];
	return (["image", "audio", "video"] as const).map((medium) =>
		roleCount(seedanceMediaWires[medium].wire, seedanceMediaWires[medium].documentedMax),
	);
}

const integers = (min: number, max: number) =>
	Array.from({ length: max - min + 1 }, (_, index) => min + index);
const unresolved = (reason: string) => ({ state: "unresolved", reason }) as const;
const resolved = (value: string | number | boolean) => ({ state: "resolved", value }) as const;
const sentAlways = unresolved("the page states no default; Siluet always sends it");

// Generation 92, 105–114 and 132. Count the Prime 4K cells separately so UHD and DCI
// never combine with the lower tiers. Only MP4 is supported at 4K.
export function happyWan4kHolds(key: Key, slice: string): CoverageItem[] {
	if (!isHappyWanKey(key) || key.model !== "happywan-prime") return [];
	const ratios = ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16", "21:9"];
	if (key.operation === "text-to-video" || isToapisHappyWanReference(key))
		ratios.push("UHD", "DCI");
	const held = { ...key, slice, state: "pending", envelope: true } as const;
	return [
		...ratios.map((ratio) => ({
			...held,
			option: "resolution × ratio",
			values: `"4K" × ${JSON.stringify(ratio)}`,
			reason: "4K MP4 exceeds the qualified Gallery limits",
		})),
		{
			...held,
			option: "dynamic_range",
			values: '"hdr"',
			reason: "HDR requires 4K and separate Gallery qualification",
		},
	];
}

// HappyWan generation 17 and 54–142. Smart and explicit seconds share the 45-second output cap.
function happyWanOptions(): DerivedOption[] {
	return [
		{
			field: "prompt",
			kind: "free-text",
			domain: { maxLength: 25000 },
			default: unresolved("a prompt is required"),
		},
		{
			field: "duration",
			kind: "integer",
			domain: { values: [-1, ...integers(2, 45)] },
			default: resolved(5),
		},
		{
			field: "resolution",
			kind: "enum",
			domain: { values: ["480p", "720p", "1080p"] },
			default: resolved("1080p"),
		},
		{
			field: "ratio",
			kind: "enum",
			domain: { values: ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16", "21:9"] },
			default: resolved("adaptive"),
		},
		{ field: "audio", kind: "boolean", domain: { values: [false, true] }, default: resolved(true) },
		{
			field: "watermark",
			kind: "boolean",
			domain: { values: [false, true] },
			default: resolved(false),
		},
		{
			field: "output_format",
			kind: "enum",
			domain: { values: ["mp4", "mov"] },
			default: resolved("mp4"),
			held: { values: ["mov"], slice: "G11a", reason: "Gallery saves only MP4", envelope: true },
		},
		sharedOptions[0],
	];
}

// Generation 16, 54–67, 121–154 and 189. Keep the unoffered combinations visible independently.
function happyWanReferenceOptions(): DerivedOption[] {
	const optional = unresolved("optional with image guidance");
	return [
		...happyWanOptions().map((option) =>
			option.field === "prompt" ? { ...option, default: optional } : option,
		),
		roleCount("reference_images", 50),
		{
			field: "audio_with_roles",
			kind: "integer",
			domain: { values: integers(0, 10) },
			default: optional,
			held: {
				values: integers(2, 10),
				slice: "G11c",
				reason: "Siluet cannot measure the 45-second total across links",
				envelope: false,
			},
		},
		{ ...roleCount("video_with_roles", 10), default: optional },
		{
			field: "reference_task_type",
			kind: "enum",
			domain: { values: ["reference", "auto"] },
			default: resolved("auto"),
			held: {
				values: ["auto"],
				slice: "G11c",
				reason: "Siluet specifies reference mode explicitly",
				envelope: false,
			},
		},
		{
			field: "reference combinations",
			kind: "enum",
			domain: { values: ["audio alone", "explicit cross-modal ordering", "local inputs"] },
			default: optional,
		},
	];
}

/** G11a pages without a prompt limit use Siluet's 4,000-byte envelope (question 10). */
const envelopePrompt: DerivedOption = {
	field: "prompt",
	kind: "free-text",
	domain: {},
	default: unresolved("a prompt is required"),
	gap: {
		state: "unknown",
		reason: "the page states no prompt limit; Siluet enforces its 4,000-byte envelope",
		question: 10,
	},
};

function hailuoOptions(tiers: string[]): DerivedOption[] {
	const metadata = (wire: string, value: boolean): DerivedOption => ({
		field: `metadata.${wire}`,
		kind: "boolean",
		domain: { values: [false, true] },
		default: resolved(value),
	});
	return [
		{
			field: "prompt",
			kind: "free-text",
			domain: { maxLength: 2000 },
			default: unresolved("a prompt is required"),
		},
		{ field: "duration", kind: "integer", domain: { values: [6, 10] }, default: resolved(6) },
		{ field: "resolution", kind: "enum", domain: { values: tiers }, default: resolved("768P") },
		metadata("prompt_optimizer", true),
		metadata("fast_pretreatment", false),
		metadata("aigc_watermark", false),
	];
}

// Grok generation lines 68–90 exclude 1080p and 21:9 only in reference mode.
function grokOptions(references: boolean): DerivedOption[] {
	const ratios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];
	return [
		envelopePrompt,
		{
			field: "duration",
			kind: "integer",
			domain: { values: integers(1, 15) },
			default: resolved(8),
		},
		{
			field: "resolution",
			kind: "enum",
			domain: { values: references ? ["480p", "720p"] : ["480p", "720p", "1080p"] },
			default: resolved("720p"),
		},
		{
			field: "aspect_ratio",
			kind: "enum",
			domain: { values: references ? ratios : [...ratios, "21:9"] },
			default: resolved("16:9"),
		},
		...(references ? [roleCount("reference_images", 7)] : []),
	];
}

/**
 * The documented text-to-video options of the G11a admission review's three rows, beside their
 * Queue rows. Callback, trace and business IDs are platform fields, and the Ext pages' `duration`
 * and `aspect_ratio` aliases are the same options.
 */
const admittedOptions: Readonly<Record<string, readonly DerivedOption[]>> = {
	// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5-flash/generation
	"seedance-2-5-flash": [
		envelopePrompt,
		{
			field: "duration",
			kind: "integer",
			domain: { values: [-1, ...integers(4, 30)] },
			default: resolved(5),
		},
		{
			field: "resolution",
			kind: "enum",
			domain: { values: ["480p", "720p"] },
			default: sentAlways,
		},
		{
			field: "aspect_ratio",
			kind: "enum",
			domain: { values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"] },
			default: sentAlways,
		},
		{
			field: "generate_audio",
			kind: "boolean",
			domain: { values: [false, true] },
			default: resolved(true),
		},
		{
			field: "output_format",
			kind: "enum",
			domain: { values: ["mp4", "mov"] },
			default: resolved("mp4"),
			held: {
				values: ["mov"],
				slice: "G11a",
				reason: "Gallery saves only MP4",
				envelope: true,
			},
		},
		sharedOptions[0],
		sharedOptions[1],
		{ ...sharedOptions[2], default: resolved(false) },
		textTools,
	],
	// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-ext/generation
	"seedance-2-ext": extOptions(15, ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"], 5),
	// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5-ext/generation
	"seedance-2.5-ext": extOptions(30, ["16:9", "9:16", "4:3", "3:4", "1:1"], 4),
	// https://docs.toapis.com/docs/en/api-reference/videos/wan2.6/generation
	"wan2.6": wan26Options(),
	// https://docs.toapis.com/docs/en/api-reference/videos/wan3.0/generation
	"wan3.0-video": wanOptions(),
	"wan3.0-video-prime": wanOptions(),
	// MAGI-2 generation 62–98. The explicit ratio sets the output in all three modes.
	"magi-2": [
		{
			field: "prompt",
			kind: "free-text",
			domain: { maxLength: 8000 },
			default: unresolved("a prompt is required in every mode"),
		},
		{
			field: "duration",
			kind: "integer",
			domain: { values: integers(4, 30) },
			default: resolved(5),
		},
		{
			field: "resolution",
			kind: "enum",
			domain: { values: ["1080p"] },
			default: resolved("1080p"),
		},
		{
			field: "aspect_ratio",
			kind: "enum",
			domain: { values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
			default: resolved("16:9"),
		},
		{
			field: "generate_audio",
			kind: "boolean",
			domain: { values: [false, true] },
			default: resolved(true),
		},
		{
			field: "seed",
			kind: "integer",
			domain: { minimum: 0, maximum: 2147483647 },
			default: unresolved("omit for a random seed"),
		},
	],
	// https://docs.toapis.com/docs/en/api-reference/videos/grok-video-1.5/generation
	"grok-video-1.5": grokOptions(false),
	// Hailuo 02 lines 136–140 and 2.3 lines 122–125. The 02 pair excludes 512P.
	"MiniMax-Hailuo-02": hailuoOptions(["512P", "768P", "1080P"]),
	"MiniMax-Hailuo-2.3": hailuoOptions(["768P", "1080P"]),
	// https://docs.toapis.com/docs/en/api-reference/videos/minimax-h3/generation
	"MiniMax-H3": h3Options(4, ["2K", "768p"], "2K", true),
	"MiniMax-H3-Highspeed": h3Options(4, ["480P", "768P"], "768P", true),
	"MiniMax-H3-Lite": h3Options(4, ["480P", "768P"], "768P", true),
	"MiniMax-H3-Max": h3Options(5, ["480P", "768P", "1080P"], "480P", false),
	// https://docs.toapis.com/docs/en/api-reference/videos/gemini-omni-flash-preview-official/generation
	"gemini-omni-flash-preview-official": geminiOptions(["720p"], null),
	// https://docs.toapis.com/docs/en/api-reference/videos/gemini-omni-1.1-flash-preview-official/generation
	"gemini-omni-1.1-flash-preview-official": geminiOptions(["360p", "720p", "1080p", "4K"], 6),
	// https://docs.toapis.com/docs/en/api-reference/videos/viduq3/generation
	"viduq3-pro": viduOptions(),
	"viduq3-turbo": viduOptions(),
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-v3/generation
	"kling-v3": klingOptions(["std", "pro", "4k"], integers(3, 15), 2500, true, [
		"cfg_scale",
		"camera_control",
	]),
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-2-6/generation
	"kling-v2-6": klingOptions(["std", "pro"], [5, 10], 2500, true, ["cfg_scale", "camera_control"]),
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-3.0-turbo/generation
	"kling-3.0-turbo": klingOptions(null, integers(3, 15), 3072, false, []),
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-v3-omni/generation
	"kling-v3-omni": klingOptions(["std", "pro", "4k"], integers(3, 15), 2500, true, []),
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-4.0/generation
	"kling-4.0": kling4Options(["720p", "1080p", "4k"], 30, ["sdr", "hdr"]),
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-4.0-flash/generation
	"kling-4.0-flash": kling4Options(["720p"], 20, ["sdr"]),
	// https://docs.toapis.com/docs/en/api-reference/videos/happyhorse/generation
	"happyhorse-1.1": [
		{
			field: "prompt",
			kind: "free-text",
			domain: { maxLength: 5000 },
			default: unresolved("a prompt is required"),
		},
		{
			field: "duration",
			kind: "integer",
			domain: { values: integers(3, 15) },
			default: resolved(5),
		},
		{
			field: "resolution",
			kind: "enum",
			domain: { values: ["720P", "1080P"] },
			default: resolved("1080P"),
		},
		{
			field: "aspect_ratio",
			kind: "enum",
			domain: { values: ["16:9", "9:16", "1:1", "4:3", "3:4", "4:5", "5:4", "9:21", "21:9"] },
			default: resolved("16:9"),
		},
		// Generation line 128 sends zero as metadata.seed on all three admitted actions.
		{
			field: "seed",
			kind: "integer",
			domain: { minimum: 0, maximum: 2_147_483_647 },
			default: unresolved("optional; omitted when unset"),
		},
		{
			field: "watermark",
			kind: "boolean",
			domain: { values: [false, true] },
			default: resolved(false),
		},
	],
};

/**
 * The MiniMax H3 page's text options for one ID (rule 3): a prompt of up to 7,000 characters (46),
 * its durations and tiers (14, 52, 58–63), the six explicit ratios (71–73) and the watermark (150).
 * H3, Highspeed and Lite take a seed with no stated bounds (156); Max alone takes
 * `metadata.extra.prompt_expansion_mode` (166–180), an optional nested enum.
 */
function h3Options(min: number, tiers: string[], tier: string, seed: boolean): DerivedOption[] {
	return [
		{
			field: "prompt",
			kind: "free-text",
			domain: { maxLength: 7000 },
			default: unresolved("a prompt is required"),
		},
		{
			field: "duration",
			kind: "integer",
			domain: { values: integers(min, 15) },
			default: resolved(5),
		},
		{ field: "resolution", kind: "enum", domain: { values: tiers }, default: resolved(tier) },
		{
			field: "aspect_ratio",
			kind: "enum",
			domain: { values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
			default: resolved("16:9"),
		},
		{
			field: "watermark",
			kind: "boolean",
			domain: { values: [false, true] },
			default: resolved(false),
		},
		...(seed
			? [
					{
						field: "seed",
						kind: "integer",
						domain: {},
						default: unresolved("optional; omitted when unset"),
					} satisfies DerivedOption,
				]
			: [
					{
						field: "metadata.extra.prompt_expansion_mode",
						kind: "enum",
						domain: { values: ["disabled", "balanced", "quality"] },
						default: resolved("balanced"),
					} satisfies DerivedOption,
				]),
	];
}

/** Wan 2.6's size-only cells (74–90); tier and ratio inputs remain pending. */
function wan26Options(): DerivedOption[] {
	const tiers = ["720p", "1080p"];
	const ratios = ["16:9", "9:16", "1:1", "4:3", "3:4"];
	const labelHold =
		"frame evidence is missing for the tier-and-ratio production wire with disable_nsfw: false";
	const metadata = unresolved("optional metadata may be omitted");
	return [
		{
			field: "prompt",
			kind: "free-text",
			domain: { maxLength: 1500 },
			default: unresolved("a prompt is required"),
		},
		{
			field: "duration",
			kind: "integer",
			domain: { values: integers(2, 15) },
			default: resolved(5),
		},
		{
			field: "size",
			kind: "enum",
			domain: { values: [...wan26Sizes] },
			default: resolved("1920*1080"),
			unlisted: {
				values: "other WIDTH*HEIGHT sizes",
				state: "unknown",
				question: 11,
				reason: "ToAPIs specifies common sizes and gives no supported dimension range",
			},
		},
		{
			field: "resolution",
			kind: "enum",
			domain: { values: tiers },
			default: resolved("1080p"),
			gap: { state: "pending", reason: labelHold },
		},
		{
			field: "aspect_ratio",
			kind: "enum",
			domain: { values: ratios },
			default: unresolved("the field is optional"),
			gap: { state: "pending", reason: labelHold },
		},
		{ field: "audio", kind: "boolean", domain: { values: [false, true] }, default: resolved(true) },
		{
			field: "watermark",
			kind: "boolean",
			domain: { values: [false, true] },
			default: resolved(false),
		},
		{
			field: "prompt_extend",
			kind: "boolean",
			domain: { values: [false, true] },
			default: resolved(true),
		},
		{
			field: "seed",
			kind: "integer",
			domain: {},
			default: unresolved("optional; omitted when unset"),
		},
		{
			field: "metadata.negative_prompt",
			kind: "free-text",
			domain: { maxLength: 500 },
			default: metadata,
		},
		{
			field: "metadata.shot_type",
			kind: "enum",
			domain: { values: ["single", "multi"] },
			default: metadata,
		},
		{
			// Count optional links. The wire takes a single string (179–181).
			field: "metadata.audio_url",
			kind: "integer",
			domain: { minimum: 0, maximum: 1 },
			default: metadata,
		},
		{
			field: "metadata.template",
			kind: "free-text",
			domain: {},
			default: metadata,
			gap: { state: "unknown", reason: "free text: question 6", question: 6 },
		},
	];
}

/**
 * Wan 3.0's documented text options on the `ratio` wire (G11a Wan 3.0 amendment). `adaptive`, the
 * page's default ratio (69), is a documented cell the composer leaves out. Smart duration `-1` (65)
 * has no output bound. The optional negative prompt (147–155) has no documented length limit.
 * The `seconds`, `aspect_ratio` and `generate_audio` aliases are the same options.
 */
function wanOptions(): DerivedOption[] {
	const boolean = (field: string, value: boolean): DerivedOption => ({
		field,
		kind: "boolean",
		domain: { values: [false, true] },
		default: resolved(value),
	});
	return [
		envelopePrompt,
		{
			field: "duration",
			kind: "integer",
			domain: { values: integers(2, 30) },
			default: resolved(5),
			unlisted: {
				values: "-1",
				state: "unknown",
				reason: "-1 is smart duration, and no output duration bound is documented",
				question: 11,
			},
		},
		{
			field: "resolution",
			kind: "enum",
			domain: { values: ["480p", "720p", "1080p"] },
			default: resolved("1080p"),
		},
		{
			field: "ratio",
			kind: "enum",
			domain: { values: ["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
			default: resolved("adaptive"),
		},
		boolean("audio", true),
		boolean("watermark", false),
		boolean("prompt_extend", true),
		{
			field: "seed",
			kind: "integer",
			domain: {},
			default: unresolved("optional; omitted when unset"),
		},
		{
			field: "metadata.negative_prompt",
			kind: "free-text",
			domain: {},
			default: unresolved("optional negative prompt may be omitted"),
			gap: { state: "unknown", reason: "free text: question 6", question: 6 },
		},
	];
}

/**
 * A Gemini Omni Official page's text and image options: 3–10 s, its tiers and 16:9 or 9:16, and in
 * `metadata` the numbers `temperature` (0–2) and `topP` (0–1). Task selects the operation.
 * Only extension explicitly excludes a previous interaction (Flash 81, 1.1 82). Gemini Omni Flash
 * states no default duration: left out, the model chooses about 10 s, with no stated bound. 1.1
 * defaults to 6 s.
 */
function geminiOptions(tiers: string[], seconds: number | null): DerivedOption[] {
	const interactionGap = "the source and scope of an interaction ID are undocumented";
	const metadataNumber = (field: string, maximum: number): DerivedOption => ({
		field,
		kind: "number",
		domain: { minimum: 0, maximum },
		default: unresolved("optional; omitted when unset"),
	});
	return [
		envelopePrompt,
		{
			field: "duration",
			kind: "integer",
			domain: { values: integers(3, 10) },
			...(seconds === null
				? {
						default: unresolved("omitted, the model chooses about 10 seconds"),
						unlisted: {
							values: "omitted",
							state: "unknown",
							reason:
								"left out, the model chooses the duration, about 10 seconds, and no output bound is documented",
							question: 11,
						},
					}
				: { default: resolved(seconds) }),
		},
		{ field: "resolution", kind: "enum", domain: { values: tiers }, default: resolved("720p") },
		{
			field: "aspect_ratio",
			kind: "enum",
			domain: { values: ["16:9", "9:16"] },
			default: resolved("16:9"),
		},
		metadataNumber("metadata.temperature", 2),
		metadataNumber("metadata.topP", 1),
		{
			field: "metadata.previous_interaction_id",
			kind: "construct",
			domain: {},
			default: unresolved(interactionGap),
			gap: { state: "pending", reason: interactionGap },
		},
	];
}

/**
 * Vidu Q3 Pro's and Turbo's text options (rule 5, batch 2): a prompt of up to 5,000 characters
 * (45), 1–16 s from 5 s (51–57), 540p–1080p from 720p (60–67), the ratios it lists as common values
 * from 16:9 (70–76), audio on by default (93–97), a seed with no stated bounds (101–103) and
 * six optional metadata settings (132–165). Generation 89, 113, 117 and 181 exclude base-only inputs.
 */
function viduOptions(): DerivedOption[] {
	return [
		{
			field: "prompt",
			kind: "free-text",
			domain: { maxLength: 5000 },
			default: unresolved("a prompt is required"),
		},
		{
			field: "duration",
			kind: "integer",
			domain: { values: integers(1, 16) },
			default: resolved(5),
		},
		{
			field: "resolution",
			kind: "enum",
			domain: { values: ["540p", "720p", "1080p"] },
			default: resolved("720p"),
		},
		{
			field: "aspect_ratio",
			kind: "enum",
			domain: { values: ["16:9", "9:16", "4:3", "3:4", "1:1"] },
			default: resolved("16:9"),
		},
		{ field: "audio", kind: "boolean", domain: { values: [false, true] }, default: resolved(true) },
		{
			field: "seed",
			kind: "integer",
			domain: {},
			default: unresolved("optional; omitted when unset"),
		},

		{
			field: "metadata.auto_subjects",
			kind: "boolean",
			domain: { values: [false, true] },
			default: resolved(false),
			gap: { state: "pending", reason: "entity library scope is unclear" },
		},
		{
			field: "metadata.movement_amplitude",
			kind: "enum",
			domain: { values: ["auto", "small", "medium", "large"] },
			default: resolved("auto"),
		},
		{
			field: "metadata.bgm",
			kind: "boolean",
			domain: { values: [false, true] },
			default: unresolved("no documented default"),
			gap: { state: "pending", reason: "interaction with audio is unspecified" },
		},
		{
			field: "metadata.voice_id",
			kind: "free-text",
			domain: {},
			default: unresolved("no documented default"),
			gap: { state: "pending", reason: "interaction with audio is unspecified" },
		},
		{
			field: "metadata.audio_type",
			kind: "enum",
			domain: { values: ["all", "speech_only", "sound-effect_only"] },
			default: resolved("all"),
		},
		{
			field: "metadata.off_peak",
			kind: "boolean",
			domain: { values: [false, true] },
			default: resolved(false),
			gap: {
				state: "pending",
				reason:
					"requires audio and separate review of pricing, 48-hour completion, cancellation and refunds",
			},
		},
	];
}

/**
 * A Kling page's text options (batch 2): its prompt limit, durations from 5 s, its `mode` tiers
 * from `std` (or Turbo's `resolution` from 720p), the three text ratios from 16:9, the audio switch
 * off by default where offered, the watermark and, in `metadata`, the negative prompt (free text),
 * `cfg_scale` (a number, 0–1 from 0.5) and camera control (a nested object) where the page lists
 * them. Only Turbo states the watermark default.
 */
function klingOptions(
	modes: string[] | null,
	durations: number[],
	prompt: number,
	audio: boolean,
	metadata: ("cfg_scale" | "camera_control")[],
): DerivedOption[] {
	const boolean = (field: string, value: boolean | null): DerivedOption => ({
		field,
		kind: "boolean",
		domain: { values: [false, true] },
		default: value === null ? sentAlways : resolved(value),
	});
	return [
		{
			field: "prompt",
			kind: "free-text",
			domain: { maxLength: prompt },
			default: unresolved("a prompt is required"),
		},
		{ field: "duration", kind: "integer", domain: { values: durations }, default: resolved(5) },
		modes
			? { field: "mode", kind: "enum", domain: { values: modes }, default: resolved("std") }
			: {
					field: "resolution",
					kind: "enum",
					domain: { values: ["720p", "1080p"] },
					default: resolved("720p"),
				},
		{
			field: "aspect_ratio",
			kind: "enum",
			domain: { values: ["16:9", "9:16", "1:1"] },
			default: resolved("16:9"),
		},
		...(audio ? [boolean("audio", false)] : []),
		boolean("watermark", modes ? null : false),
		...(modes
			? [
					{
						field: "metadata.negative_prompt",
						kind: "free-text",
						domain: { maxLength: 2500 },
						default: unresolved("optional negative prompt may be omitted"),
					} satisfies DerivedOption,
				]
			: []),
		...(metadata.includes("cfg_scale")
			? [
					{
						field: "metadata.cfg_scale",
						kind: "number",
						domain: { minimum: 0, maximum: 1 },
						default: resolved(0.5),
					} satisfies DerivedOption,
				]
			: []),
		...(metadata.includes("camera_control")
			? [
					{
						field: "metadata.camera_control",
						kind: "construct",
						// ToAPIs Kling v2.6 (891de742, lines 138–140) and v3 (ab1fdbf9,
						// lines 176–178) name object keys, not values. Even v2.6's six
						// movement names have no documented ranges.
						domain: {},
						default: unresolved("optional camera control may be omitted"),
						gap: {
							state: "unknown",
							question: 11,
							reason:
								"uses nested object in metadata.camera_control with no documented camera type or configuration values",
						},
					} satisfies DerivedOption,
				]
			: []),
	];
}

/**
 * A Kling 4.0 page's text options (rule 7): a prompt of up to 8,000 characters (33), 3 s to its
 * maximum from 5 s (37–39), its tiers from 720p (43–45), its dynamic ranges from `sdr` (49–51), the
 * four explicit ratios beside `auto`, the model's default when omitted (55), and the watermark,
 * with no stated default (73–75). `hdr` is 10-bit output Gallery cannot save yet.
 */
function kling4Options(tiers: string[], maxSeconds: number, ranges: string[]): DerivedOption[] {
	return [
		{
			field: "prompt",
			kind: "free-text",
			domain: { maxLength: 8000 },
			default: unresolved("a prompt is required"),
		},
		{
			field: "duration",
			kind: "integer",
			domain: { values: integers(3, maxSeconds) },
			default: resolved(5),
		},
		{ field: "resolution", kind: "enum", domain: { values: tiers }, default: resolved("720p") },
		{
			field: "dynamic_range",
			kind: "enum",
			domain: { values: ranges },
			default: resolved("sdr"),
			...(ranges.includes("hdr") && {
				held: {
					values: ["hdr"],
					slice: "G11a",
					reason: "HDR is 10-bit output Gallery cannot save yet",
					envelope: true,
				},
			}),
		},
		{
			field: "aspect_ratio",
			kind: "enum",
			domain: { values: ["auto", "16:9", "9:16", "1:1", "21:9"] },
			default: resolved("auto"),
		},
		{
			field: "watermark",
			kind: "boolean",
			domain: { values: [false, true] },
			default: sentAlways,
		},
	];
}

/** The Ext wire's documented text options: seconds, a ratio in `size` and the fixed 720p. */
function extOptions(max: number, ratios: string[], seconds: number): DerivedOption[] {
	return [
		envelopePrompt,
		{
			field: "seconds",
			kind: "integer",
			domain: { values: integers(4, max) },
			default: resolved(seconds),
		},
		{ field: "size", kind: "enum", domain: { values: ratios }, default: resolved("16:9") },
		{ field: "resolution", kind: "enum", domain: { values: ["720p"] }, default: resolved("720p") },
	];
}

const seedance2Prompt: DerivedOption = {
	field: "prompt",
	kind: "free-text",
	domain: {},
	default: { state: "unresolved", reason: "a prompt is required" },
	gap: {
		state: "unknown",
		reason:
			"the page recommends up to 500 Chinese characters or 1,000 English words; Siluet enforces its 4,000-byte envelope",
		question: 11,
	},
};

// Seedance 2 generation lines 60–85, 193–242 and 289–301. Record the guide defaults
// here even where Siluet starts with explicit choices to keep the output bounded.
function seedance2Options(model: string, text = false): DerivedOption[] {
	const standard = model === "seedance-2";
	const fastText = text && model === "seedance-2-fast";
	const higherTiers = standard ? ["1080p", "4k"] : [];
	return [
		seedance2Prompt,
		{
			field: "duration",
			kind: "integer",
			// Fast text sends only -1 for Auto. The documented 0 default is its alias.
			domain: fastText ? { values: [-1, ...integers(4, 15)] } : { minimum: 4, maximum: 15 },
			default: resolved(0),
			unlisted: fastText
				? undefined
				: {
						values: "-1, 0",
						state: "unknown",
						reason: "the guide gives no maximum output length for Auto duration",
						question: 11,
					},
		},
		{
			field: "resolution",
			kind: "enum",
			domain: { values: ["480p", "720p", ...higherTiers] },
			default: resolved("720p"),
			...(standard && {
				held: text
					? {
							values: ["4k"],
							slice: "G11a",
							reason: "The BytePlus 4k tier exceeds Gallery limits",
							envelope: true,
						}
					: {
							values: higherTiers,
							slice: "G11b",
							reason: "Gallery has yet to qualify 1080p and 4k across all permitted input ratios",
							envelope: true,
						},
			}),
		},
		{
			field: "aspect_ratio",
			kind: "enum",
			domain: {
				values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", ...(fastText ? ["adaptive"] : [])],
			},
			default: resolved(standard ? "adaptive" : "16:9"),
			unlisted: fastText ? undefined : adaptive,
		},
		{
			field: "generate_audio",
			kind: "boolean",
			domain: { values: [false, true] },
			default: resolved(true),
		},
		...sharedOptions.map((option) =>
			!text && option.held ? { ...option, held: { ...option.held, slice: "G11b" } } : option,
		),
		text ? textTools : likenessGroup,
	];
}

// Flash generation lines 60–76. Frames require Adaptive and accept an optional likeness group.
function flashFrameOptions(): DerivedOption[] {
	const duration: DerivedOption = {
		field: "duration",
		kind: "integer",
		domain: { values: integers(4, 30) },
		default: resolved(5),
		unlisted: {
			values: "-1",
			state: "unknown",
			reason: "Smart duration has not been qualified for Flash frames",
			question: 11,
		},
	};
	const common = admittedOptions["seedance-2-5-flash"]
		.filter(({ field }) => field !== "tools" && field !== "aspect_ratio")
		.map((option) =>
			option.field === "duration"
				? duration
				: option.held
					? { ...option, held: { ...option.held, slice: "G11b" } }
					: option,
		);
	return [
		...common,
		{ field: "aspect_ratio", kind: "enum", domain: { values: ["adaptive"] }, default: sentAlways },
		likenessGroup,
	];
}

/** G11d's edit obligations under the approved evidence, once the exact key is admitted. */
export function flashEditCoverage(evidence: ReturnType<typeof measuredFlashEvidence>) {
	if (!localMp4Qualified || !localFlashMp4Qualified) return null;
	const stale = measuredFlashEvidenceProblem(evidence);
	const key = flashEditOperation.key;
	const text = rows.find(
		(row) => row.key.model === key.model && row.key.operation === "text-to-video",
	);
	if (!text) throw new Error("Missing Flash generation page contract.");
	const options = admittedOptions[key.model]
		.filter(({ field }) =>
			[
				"prompt",
				"resolution",
				"generate_audio",
				"output_format",
				"return_last_frame",
				"seed",
				"watermark",
			].includes(field),
		)
		.map((option) =>
			option.held ? { ...option, held: { ...option.held, slice: "G11d" } } : option,
		);
	const row: DerivedRow = {
		...coverageRow(text),
		operations: [key.operation],
		counts: { [key.operation]: null },
		// Keep a stale row explicit so a previously loaded contract cannot cover it.
		...(stale && { countHeld: true as const, pending: [`G11d: ${stale}`] }),
		options: [
			...options,
			roleCount("video_with_roles", 5),
			likenessGroup,
			{
				field: "video_with_roles[].url",
				kind: "construct",
				domain: {},
				default: unresolved("a source URL is required"),
				gap: {
					state: "pending",
					reason: "public source links are held because Flash edits require a measured local file",
				},
			},
		],
	};
	const coverage: VerifiedOptions = {
		key,
		offered: {
			prompt: { maxBytes: 4000 },
			resolution: { values: ["480p", "720p"] },
			generate_audio: { values: [false, true] },
			output_format: { values: ["mp4"] },
			return_last_frame: { values: [false] },
			video_with_roles: { minimum: 1, maximum: 1 },
		},
	};
	return { row, coverage: stale ? null : coverage };
}

const admittedFlashEdit = flashEditCoverage(measuredFlashEvidence());
export const toapisVideoOptions: readonly VerifiedOptions[] = admittedFlashEdit?.coverage
	? [...textAndReferenceOptions, admittedFlashEdit.coverage]
	: textAndReferenceOptions;

function documentedMediaOptions(key: VideoQueueRow["key"]) {
	if (isExtReference(key))
		return [
			...admittedOptions[key.model],
			roleCount("reference_images", extReferenceLimit(key.model)),
		];
	// Seedance 2.5 Ext generation lines 44, 64–80 and 101. The provider refuses 15 seconds here.
	if (isExtMixed(key))
		return [
			...admittedOptions[key.model].map((option) =>
				option.field === "seconds"
					? { ...option, domain: { values: integers(4, 30).filter((n) => n !== 15) } }
					: option,
			),
			...(
				[
					["reference_images", extMixedLimits.image],
					["video_with_roles", extMixedLimits.video],
					["audio_with_roles", extMixedLimits.audio],
				] as const
			).map(([wire, max]) => ({
				...roleCount(wire, max),
				default: unresolved("each list may be left out beside another"),
			})),
		];
	if (isKlingOmniReference(key))
		return [...admittedOptions[key.model], roleCount("metadata.image_list", null)];
	if (isKling4Reference(key))
		return [
			...admittedOptions[key.model].map((option) =>
				option.held ? { ...option, held: { ...option.held, slice: "G11c" } } : option,
			),
			roleCount("image_urls", kling4ReferenceLimit),
		];
	if (isGrokReference(key)) return grokOptions(true);
	if (isFlashFrame(key)) return flashFrameOptions();
	// Wan 2.6 generation 45–195, 244–254. Image mode uses a tier and optional ratio.
	if (isWan26Frame(key))
		return admittedOptions[key.model].flatMap<DerivedOption>((option) => {
			if (option.field === "size" || option.field === "metadata.shot_type") return [];
			if (option.field === "prompt")
				return { ...option, default: unresolved("the prompt may be omitted with an image") };
			if (option.field === "resolution" || option.field === "aspect_ratio") {
				const { gap: _, ...offered } = option;
				return offered;
			}
			return option;
		});
	// Kling 4.0 Flash generation line 55 says the ratio has no effect with a starting frame.
	if (isKlingFlashFrame(key))
		return admittedOptions[key.model].filter(({ field }) => field !== "aspect_ratio");
	if (isKlingOmniFrame(key) || isGeminiOmniFrame(key) || isGrokFrame(key))
		return [...admittedOptions[key.model]];
	if (isSeedance2Frame(key)) return seedance2Options(key.model);
	// HappyHorse generation lines 53 and 111 allow a blank prompt and ignore the ratio.
	if (isHappyHorseFrame(key))
		return admittedOptions[key.model].flatMap<DerivedOption>((option) => {
			if (option.field === "aspect_ratio") return [];
			if (option.field === "prompt")
				return {
					...option,
					default: unresolved("the prompt may be omitted with a starting frame"),
				};
			return option;
		});
	if (isHailuoFrame(key))
		return key.operation === "first-and-last-frame-to-video"
			? hailuoOptions(["768P", "1080P"])
			: [...admittedOptions[key.model]];
}

/** The ToAPIs video coverage rows. A stale note leaves its row's key pending (G11a). */
export function toapisVideoCoverageRows(
	statusGuide: string = videoStatusGuide.sha256,
): DerivedRow[] {
	const coverage = rows.map((row): DerivedRow => {
		const stale = noteProblem(row, statusGuide);
		const mediaOptions = documentedMediaOptions(row.key);
		if (mediaOptions)
			return {
				...coverageRow(row),
				...(stale && {
					countHeld: true as const,
					pending: [`${row.references ? "G11c" : "G11b"}: ${stale}`],
				}),
				options: mediaOptions,
			};

		const admitted = isSeedance2Text(row.key)
			? seedance2Options(row.key.model, true)
			: isToapisHappyWanReference(row.key)
				? happyWanReferenceOptions()
				: isHappyWanKey(row.key)
					? happyWanOptions()
					: isHappyHorseReference(row.key)
						? [...admittedOptions[row.key.model], ...referenceCounts(row)]
						: isH3Frame(row.key) || isLegacyKlingFrame(row.key)
							? admittedOptions[row.key.model].filter(
									(option) =>
										option.field !== "aspect_ratio" &&
										// v2.6 audio forces pro. Its 1080p hold is already counted under the tier.
										!(row.key.model === "kling-v2-6" && option.field === "audio"),
								)
							: admittedOptions[row.key.model];
		if (admitted)
			return {
				...coverageRow(row),
				pending: stale ? [`G11a: ${stale}`] : [],
				...(stale && { countHeld: true as const }),
				options: admitted.map((option) =>
					(row.frames || row.references) && option.held && isHappyWanKey(row.key)
						? { ...option, held: { ...option.held, slice: row.frames ? "G11b" : "G11c" } }
						: row.frames && row.prompt.optional && option.field === "prompt"
							? {
									...option,
									default: unresolved(
										"frames satisfy the input requirement, so the prompt may be omitted",
									),
								}
							: option,
				),
			};
		const text = row.key.operation === "text-to-video";
		// Text and the image-and-audio key (G11c) hold both Auto durations under question 11.
		const autoHeld = text || row.references?.media !== undefined;
		const options = row.fields
			.filter(({ wire }) => wire !== "tools" && !sharedOptions.some(({ field }) => field === wire))
			// Compare each row with Mini's full documented domain so omitted choices stay visible.
			.map(
				(field): QueueField =>
					miniDocumentedFields.find(({ wire }) => wire === field.wire) ?? field,
			)
			.map(
				(field): DerivedOption => ({
					field: field.wire,
					kind: field.kind,
					domain:
						field.wire === "duration" && field.min !== undefined && field.max !== undefined
							? {
									values: [
										...(autoHeld ? [] : [-1, 0]),
										...Array.from(
											{ length: field.max - field.min + 1 },
											(_, index) => Number(field.min) + index,
										),
									],
								}
							: { values: [...(field.values ?? [false, true])] },
					default: {
						state: "resolved",
						value: field.wire === "aspect_ratio" ? "adaptive" : (field.preselect ?? null),
					},
					...(field.wire === "aspect_ratio" && { unlisted: adaptive }),
					...(field.wire === "duration" && autoHeld && { unlisted: autoDuration }),
				}),
			);
		return {
			...coverageRow(row),
			options: [
				seedance2Prompt,
				...options,
				...sharedOptions,
				text ? textTools : likenessGroup,
				...referenceCounts(row),
			],
		};
	});
	// Standard 2.5 queues through the released adapter. These rows only measure coverage.
	for (const operation of seedance25Page.operations)
		coverage.push({
			model: seedance25Page.model,
			route: seedance25Page.route,
			media: "video",
			operations: [operation],
			category: null,
			catalog: seedance25Page.markdownSha256,
			rest: null,
			spec: null,
			basis: null,
			d4: { d4: "declared" },
			pending: [],
			inputs: [],
			options: seedance25Fields(operation).map(descriptorOption),
		});
	const edit = flashEditCoverage({ ...measuredFlashEvidence(), statusGuide });
	return edit ? [...coverage, edit.row] : coverage;
}

/** A coverage row's frame for one ToAPIs Queue row: its key, D4 state and count. */
function coverageRow(row: (typeof rows)[number]): Omit<DerivedRow, "options"> {
	return {
		model: row.key.model,
		media: "video",
		route: row.key.route,
		operations: [row.key.operation],
		category: null,
		catalog: null,
		rest: null,
		spec: null,
		basis: row.basis ?? null,
		d4: row.d4,
		pending: [],
		counts: { [row.key.operation]: row.count },
		inputs: [],
	};
}

/**
 * A held ToAPIs text-to-video key's first missing admission fact, in the G11a review's order
 * (availability, request, acknowledgement, recovery, status route, count, container, frames,
 * Save bound, D4), as its pending reason names it. A missing model listing affects every mode on this route.
 */
export function heldTextFact(key: {
	provider: string;
	route: string;
	model: string;
	operation: string;
}) {
	if (key.provider !== "toapis" || key.route !== "POST /v1/videos/generations") return [];
	const entry = inventory.text.find((candidate) => candidate.model === key.model);
	if (
		key.operation !== "text-to-video" &&
		entry?.disposition !== "redirected" &&
		entry?.disposition !== "availability"
	)
		return [];
	return entry && "firstMissing" in entry ? [`first missing fact: ${entry.firstMissing}`] : [];
}
