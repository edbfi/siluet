// The nominal frame of each Poyo.ai video cell and its verdict under D6 until G14 (catalog
// engine spec, "Frames"). A cell is one value of each frame-bearing field. Its frame comes, in
// order, from a stated frame or bound with provenance, an explicit `W*H` value, or a label reading
// (tier × ratio, case-insensitive, with a tier in the model ID such as `/4K`). G14 moves the stated
// frames and codec cells into its own records and widens the caps through `videoCellEligible`.
import { isFrameOperation } from "../../../../../shared/media-catalog/frame-roles";
import {
	happyWanOperations,
	poyoHappyWanModels,
} from "../../../../../shared/media-catalog/poyo-happywan";
import type { Cell } from "../../../../../shared/video-studio/cells";
import {
	cellRatio,
	explicitFrame,
	idTier,
	labelVerdict,
	ratioOf,
} from "../../../../../shared/video-studio/frame-geometry";
import {
	type Frame,
	fitsLabelFrame,
	labelFrameLimits,
} from "../../../../../shared/video-studio/frame-limits";
import { frameAt, statedShape } from "../../../../../shared/video-studio/frame-shape";
import { klingStandardFrameTier } from "../../../../../shared/video-studio/kling-standard";
import {
	kling30Pair,
	klingStandardPairTier,
} from "../../../../../shared/video-studio/kling30-pair";
import { hailuo23Model } from "../../../../../shared/video-studio/poyo-hailuo";
import { referenceOperations } from "../../../../../shared/video-studio/poyo-references";
import { frameBounds } from "./bounds";
import type {
	FrameBound,
	FrameEvidence,
	FrameRecords,
	FrameSource,
	InputFollowing,
	LabelNote,
	StatedFrame,
	StatedSource,
} from "./evidence";
import { explicitRatios } from "./explicit-ratios";
import { firstFrameFramingFor, firstFrameShape } from "./first-frame";
import { followingRecord, inputFollowing } from "./input-following";
import { statedFrames } from "./stated-frames";
import { codecCells, codecReason, labelNotes, textAutoNotes } from "./tiers";

/** One cell's verdict: offered within the caps, held over them, a codec D6 refuses, or unknown. */
export type CellVerdict =
	| { readonly state: "offered"; readonly basis: { readonly kind: "tier" } }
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
			readonly edge: number;
			readonly area: number;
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
const unknown = (reason: string): CellVerdict => ({ state: "unknown", question: 11, reason });

/** The suffix an over-cap stated frame takes on an input-following operation. */
const textModeFrame = "(text-mode frame; image mode follows the starting frame)";

const sized = (frame: Frame, basis: FrameBasis, over: string): CellVerdict =>
	fitsLabelFrame(frame)
		? { state: "offered", frame, basis }
		: { state: "envelope", frame, basis, reason: `${over}: over Gallery's video frame limits` };

/**
 * One cell of an input-following frame operation (decision 4): a stated frame only classifies an
 * over-cap cell as envelope, a ratio of `auto` or `adaptive` follows the frame only where quoted,
 * and the tier is offered within its shape bound, its frame read at the stated shape.
 */
function followingVerdict(
	model: string,
	operation: string,
	cell: Cell,
	record: InputFollowing,
	stated: readonly StatedFrame[],
): CellVerdict {
	const implicit =
		operation === kling30Pair.operation ? klingStandardPairTier({ ...kling30Pair, model }) : null;
	if (implicit && Object.keys(cell).length) return unknown("Standard pairs take no frame settings");
	const tier =
		implicit ??
		(typeof cell.resolution === "string"
			? cell.resolution.toLowerCase()
			: idTier(model)?.toLowerCase());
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
		following = inputFollowing,
		firstFrames,
		explicit: ratioNotes = explicitRatios,
	}: FrameRecords = {},
	operation = "text-to-video",
): CellVerdict {
	if (model === hailuo23Model) {
		if (
			Object.keys(cell).length !== 1 ||
			(cell.resolution !== "768p" && cell.resolution !== "1080p")
		)
			return unknown("Hailuo 2.3 requires a documented tier alone");
		// Poyo.ai chooses the text output shape. Image mode still needs a C1 shape bound.
		if (operation === "text-to-video") return { state: "offered", basis: { kind: "tier" } };
	}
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
			const fixed = klingStandardFrameTier({
				provider: "poyo",
				route: "POST /api/generate/submit",
				model,
				operation,
			});
			if (fixed && Object.keys(cell).length)
				return unknown("Standard fixes the frame tier without a resolution or ratio field");
			const tier = fixed ?? String(cell.resolution ?? "no tier");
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
		if (record) return followingVerdict(model, operation, cell, record, stated);
	}
	// Explicit framing needs a record that ties the output ratio to this image mode.
	// A vendor record covers only the tiers and ratios its pages state.
	if (referenceOperations.includes(operation) || isFrameOperation(operation)) {
		const ratioNote = ratioNotes.find(
			(entry) => entry.model === model && entry.operations.includes(operation),
		);
		if (!ratioNote)
			return unknown(
				isFrameOperation(operation)
					? "no documented frame bound for image mode"
					: "no documented frame bound for reference mode",
			);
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
			edge: bound.edge,
			area: bound.area,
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
	if (
		!frame &&
		happyWanOperations.some((mode) => mode === operation) &&
		poyoHappyWanModels.some((id) => id === model)
	)
		return unknown(`${label}: no stated HappyWan frame`);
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
	const read = labelVerdict(tier, ratio, label);
	if (read.state === "unknown") return read;
	const note = labelNotes.find(
		(entry) => entry.model === model && lower(entry.tier) === lower(tier),
	);
	return { ...read, basis: { kind: "label", ...(note && { note }) } };
}
