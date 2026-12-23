// What each verified operation's composer offers today, read from the shipped constants and the
// derived rows, so coverage notices when a creator option leaves the composer. Fixed values (the
// D4 `false`, a pinned `n: 1`, a fixed sentinel such as Seedance edit's `-1`) are not choices and
// are not listed. Nothing here reads a generated projection: the deriver and coverage pass the
// rows in.

import { toapisVideoQueueRowFor } from "../../src/lib/server/providers/toapis/video-rows";
import {
	poyoAspectRatios,
	poyoPromptLimits,
	seedreamBackgrounds,
	seedreamResolutions,
	toapisSeedreamResolutions,
} from "../../src/lib/shared/image-studio/seedream-options";
import { zImagePromptCharacters, zImageSizes } from "../../src/lib/shared/image-studio/z-image";
import { derivedVerifiedOperations } from "../../src/lib/shared/media-catalog/derived-verified";
import { offeredFormats } from "../../src/lib/shared/media-catalog/formats";
import { isToapisHappyWanReference } from "../../src/lib/shared/media-catalog/happywan-reference";
import { poyoLayerRow } from "../../src/lib/shared/media-catalog/poyo-layer";
import {
	type QueueField,
	type QueueKey,
	type QueueRow,
	sameQueueKey,
	type VideoQueueRow,
} from "../../src/lib/shared/media-catalog/queue-row";
import {
	type flashEditOperation,
	h3MaxOperation,
	releasedOperations,
	seedanceOperations,
} from "../../src/lib/shared/media-catalog/registry";
import { extMixedLimits, isExtMixed } from "../../src/lib/shared/media-catalog/seedance-ext";
import { seedance25Page } from "../../src/lib/shared/media-catalog/toapis/seedance-2-5";
import {
	seedream55Page,
	standardPromptSupported,
} from "../../src/lib/shared/media-catalog/toapis/seedream-5.5";
import { seedanceMediaWires } from "../../src/lib/shared/media-catalog/toapis-mini";
import { isWan26Generation } from "../../src/lib/shared/media-catalog/toapis-wan26";
import { type OfferedCells, rectangular } from "../../src/lib/shared/video-studio/cells";
import { labelVerdict } from "../../src/lib/shared/video-studio/frame-geometry";
import { kling30Pair } from "../../src/lib/shared/video-studio/kling30-pair";
import { promptEnvelope } from "../../src/lib/shared/video-studio/prompt-limit";
import {
	seedanceDuration,
	seedanceResolutions,
	seedanceSeedLimits,
	videoRatios,
} from "../../src/lib/shared/video-studio/seedance";
import type { DerivedRow } from "./derive";
import { formatEvidence } from "./format-evidence";
import { queueRow } from "./queue-build";
import { toapisQueueRows } from "./toapis-derive";

export type Offered =
	/** Listed values, and `custom` where a documented custom range is offered beside them. */
	| { readonly values: readonly unknown[]; readonly custom?: true }
	| {
			readonly minimum: number;
			readonly maximum: number;
			readonly decimal?: true;
			readonly combinationGap?: string;
	  }
	| { readonly maxCodePoints: number }
	| { readonly rgb: true }
	| { readonly maxBytes: number };

type Key =
	| typeof flashEditOperation.key
	| (typeof releasedOperations)[number]["key"]
	| (typeof derivedVerifiedOperations)[number]["key"];
/**
 * A verified or contract-covered key's choices: its per-field offer and, on a video key whose frame
 * cells are not a cross product, the cells it offers and holds.
 */
export type VerifiedOptions = {
	readonly key: Key;
	readonly offered: Record<string, Offered>;
	readonly cells?: OfferedCells;
};

/**
 * The one accessor for a covered key's frame combinations: its own cells, or the cross product of
 * its per-field listed values when it has none.
 */
export function offeredCombinations(
	entries: readonly VerifiedOptions[],
	key: { readonly provider: string; readonly model: string; readonly operation: string },
	fields: readonly string[] = ["resolution", "aspect_ratio", "dynamic_range"],
): OfferedCells | undefined {
	const entry = entries.find(
		(candidate) =>
			candidate.key.provider === key.provider &&
			candidate.key.model === key.model &&
			candidate.key.operation === key.operation,
	);
	if (!entry) return undefined;
	if (entry.cells) return entry.cells;
	return rectangular(
		Object.fromEntries(
			fields.flatMap((field) => {
				const choice = entry.offered[field];
				return choice && "values" in choice
					? [[field, choice.values as (string | number | boolean)[]]]
					: [];
			}),
		),
	);
}

/** The formats a row's own `output_format` offers, as the composer reads them. */
function rowFormats(rows: readonly DerivedRow[], model: string): Offered {
	const row = rows.find((candidate) => candidate.model === model);
	const option = row?.options.find(({ field }) => field === "output_format");
	const formats = offeredFormats(formatEvidence(option));
	return { values: formats.state === "offered" ? formats.values : [] };
}

const seedream = (edit: boolean, formats: Offered): Record<string, Offered> => ({
	prompt: { maxCodePoints: poyoPromptLimits.max },
	size: { values: edit ? [...poyoAspectRatios, "auto"] : poyoAspectRatios },
	resolution: { values: seedreamResolutions },
	background: { values: seedreamBackgrounds },
	output_format: formats,
});
const { fields } = h3MaxOperation.descriptor;

/**
 * Released Seedream 5.5's ToAPIs composer (G3): the shipped tiers or a custom size, and the
 * `metadata` format, background and watermark. G10a-3 offers the rest of its page.
 */
const toapisSeedream: Record<string, Offered> = {
	size: { values: [...toapisSeedreamResolutions, ...poyoAspectRatios], custom: true },
	resolution: { values: toapisSeedreamResolutions },
	aspect_ratio: { values: poyoAspectRatios },
	prompt: { maxCodePoints: 5000 },
	...(standardPromptSupported && { optimize_prompt_options: { values: ["standard"] } }),
	"metadata.output_format": { values: seedream55Page.outputFormat.values },
	"metadata.background": { values: seedreamBackgrounds },
	"metadata.watermark": { values: [false, true] },
};

/**
 * The released Seedance controls in routes/video and seedanceRequest. Only text lets
 * the creator choose a ratio. The media modes fix adaptive and edit fixes duration too.
 */
function seedanceChoices({
	key,
	mode,
	roles,
}: (typeof seedanceOperations)[number]): VerifiedOptions {
	const offered: Record<string, Offered> = {
		prompt: promptEnvelope,
		resolution: { values: seedanceResolutions },
		generate_audio: { values: [false, true] },
		output_format: { values: ["mp4"] },
		return_last_frame: { values: [false] },
	};
	if (mode === "edit") offered.video_with_roles = { minimum: roles.length, maximum: roles.length };
	else {
		offered.duration = seedanceDuration;
		offered.seed = seedanceSeedLimits;
		offered.watermark = { values: [false, true] };
	}
	if (mode !== "generate") return { key, offered };
	offered.aspect_ratio = { values: videoRatios };
	offered.tools = { values: ["web_search"] };
	return {
		key,
		offered,
		cells: {
			...rectangular({ resolution: seedanceResolutions, aspect_ratio: videoRatios }),
			held: rectangular({
				resolution: seedance25Page.tiers,
				aspect_ratio: seedance25Page.ratios,
			}).offered.flatMap((cell) => {
				// Over-limit nominal dimensions need exact frame evidence (question 11).
				const verdict = labelVerdict(String(cell.resolution), String(cell.aspect_ratio));
				return verdict.state === "unknown" ? [{ cell, ...verdict }] : [];
			}),
		},
	};
}

/** ToAPIs image choices per verified key. */
const toapisOffered: Record<string, Record<string, Offered>> = {
	"doubao-seedream-5-5 text-to-image": toapisSeedream,
	"doubao-seedream-5-5 reference-image-edit": toapisSeedream,
};

/** Poyo.ai choices per verified key. */
function poyoOffered(rows: readonly DerivedRow[]): Record<string, Record<string, Offered>> {
	const formats = rowFormats(rows, "seedream-5.5");
	return {
		"seedream-5.5 text-to-image": seedream(false, formats),
		"seedream-5.5 reference-image-edit": seedream(true, formats),
		"z-image text-to-image": {
			prompt: { maxCodePoints: zImagePromptCharacters },
			size: { values: zImageSizes },
		},
		// The edit composer offers every size as an optional choice.
		"z-image reference-image-edit": {
			prompt: { maxCodePoints: zImagePromptCharacters },
			size: { values: zImageSizes },
		},
		"h3-max text-to-video": {
			prompt: { maxCodePoints: h3MaxOperation.descriptor.prompt.maxCodePoints },
			duration: { minimum: fields.duration.min, maximum: fields.duration.max },
			resolution: { values: fields.resolution.values },
			aspect_ratio: { values: fields.aspect_ratio.values },
		},
	};
}

function fieldOffer(field: QueueField): Offered {
	switch (field.kind) {
		case "color":
			return { rgb: true };
		case "enum":
			return { values: field.values ?? [], ...((field.custom || field.ratio) && { custom: true }) };
		case "free-text":
			// A byte cap can exclude four-byte characters even when the code point limit fits.
			return field.maxLength === undefined ||
				(field.maxBytes !== undefined && field.maxBytes < 4 * field.maxLength)
				? { maxBytes: field.maxBytes ?? 0 }
				: { maxCodePoints: field.maxLength };
		case "boolean":
			return { values: [false, true] };
		case "number":
		case "integer":
			return {
				...(field.kind === "number" && { decimal: true as const }),
				minimum: field.min ?? Number.MIN_SAFE_INTEGER,
				maximum: field.max ?? Number.MAX_SAFE_INTEGER,
			};
	}
}

/** What a queue row's composer offers: its prompt limit and every field it sends. */
export function queueRowOffered(
	queued: Pick<QueueRow, "prompt" | "fields">,
): Record<string, Offered> {
	return {
		prompt: { maxCodePoints: queued.prompt.max },
		...Object.fromEntries(queued.fields.map((field) => [field.wire, fieldOffer(field)])),
	};
}

/**
 * What a Poyo.ai key verified on the derived path offers, for its own operation, with a video
 * row's frame cells. A row that no longer queues offers none.
 */
export function derivedOffered(rows: readonly DerivedRow[], key: QueueKey) {
	if (sameQueueKey(key, poyoLayerRow.key)) return { offered: queueRowOffered(poyoLayerRow) };
	if (key.provider === "toapis") {
		const video = toapisVideoQueueRowFor(key);
		// A row that holds frame cells (Wan 3.0) names them, as a Poyo.ai row does.
		if (video)
			return {
				offered: offeredToapisVideo(video),
				...(video.cells?.held.length && { cells: video.cells }),
			};
		const row = toapisQueueRows().find(
			(row) => row.key.model === key.model && row.key.operation === key.operation,
		);
		return { offered: row ? queueRowOffered(row) : {} };
	}
	const row = rows.find((candidate) => candidate.model === key.model);
	const queued = row && queueRow(row, key.operation);
	if (!queued || typeof queued === "string") return { offered: {} };
	// A rectangular key, such as explicit W*H frames, is its offer alone (R1.14).
	return {
		offered: queueRowOffered(queued),
		...(queued.cells?.held.length && { cells: queued.cells }),
	};
}

/** A Kling 3.0 pair is verified for its named subjects alone, so a withdrawn source ends that. */
export function withdrawnSubjects(
	rows: readonly DerivedRow[],
	key: { readonly provider: string; readonly model: string; readonly operation: string },
) {
	if (
		key.provider !== kling30Pair.provider ||
		key.model !== kling30Pair.model ||
		key.operation !== kling30Pair.operation
	)
		return false;
	const row = rows.find(({ model }) => model === key.model);
	const queued = row && queueRow(row, kling30Pair.operation);
	return typeof queued !== "object" || !queued.subjects;
}

/** Each group needs one slot. Count missing combinations once, on the audio option. */
function referenceOffers({ references }: VideoQueueRow): Record<string, Offered> {
	if (!references) return {};
	const { media, min, max, wire } = references;
	if (!media) return { [wire]: { minimum: min, maximum: max } };
	const image = Math.min(seedanceMediaWires.image.documentedMax, max - 1);
	const audio = Math.min(seedanceMediaWires.audio.documentedMax, max - 1);
	return {
		[seedanceMediaWires.image.wire]: { minimum: 1, maximum: image },
		[seedanceMediaWires.audio.wire]: {
			minimum: 1,
			maximum: audio,
			...(image + audio > max && {
				combinationGap: `composer allows up to ${max} image and audio links combined`,
			}),
		},
	};
}

export function offeredToapisVideo(row: VideoQueueRow): Record<string, Offered> {
	// Each fixed value is the one offered: Mini's last-frame switch, 2.5 flash's MP4 and the Ext
	// rows' 720p. The D4 flag adds no option.
	const fixed = Object.entries(row.fixed ?? {}).filter(([wire]) => wire !== "disable_nsfw");
	return {
		...queueRowOffered(row),
		...(isToapisHappyWanReference(row.key) && { audio_with_roles: { minimum: 0, maximum: 1 } }),
		...(isExtMixed(row.key) && {
			video_with_roles: { minimum: 0, maximum: extMixedLimits.video },
			audio_with_roles: { minimum: 0, maximum: extMixedLimits.audio },
		}),
		...(isWan26Generation(row.key) &&
			row.wanAudio && {
				[row.wanAudio.wire]: { minimum: 0, maximum: 1 },
			}),
		...Object.fromEntries(fixed.map(([wire, value]) => [wire, { values: [value] }])),
		...referenceOffers(row),
	};
}

/** Keep H3 Max’s explicit cell order so coverage tracks omitted adaptive ratios per tier. */
const shippedCells = (operation: Key) =>
	operation.model === h3MaxOperation.descriptor.model &&
	operation.operation === h3MaxOperation.descriptor.operation
		? { cells: h3MaxOperation.descriptor.cells }
		: {};

/** Each verified operation's composer choices, given the derived rows they are checked against. */
export function verifiedOptions(rows: readonly DerivedRow[]): readonly VerifiedOptions[] {
	const offered = poyoOffered(rows);
	return [
		...releasedOperations.map((operation) => {
			const seedance = seedanceOperations.find((entry) => entry === operation);
			if (seedance) return seedanceChoices(seedance);
			const { key } = operation;
			return {
				key,
				offered:
					(key.provider === "poyo" ? offered : toapisOffered)[`${key.model} ${key.operation}`] ??
					{},
				...shippedCells(key),
			};
		}),
		...derivedVerifiedOperations
			.filter(({ key }) => !withdrawnSubjects(rows, key))
			.map(({ key }) => ({ key, ...derivedOffered(rows, key) })),
	];
}
