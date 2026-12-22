import { withFrameAuto } from "./providers/poyo/frame-auto";
import { seedance26 } from "./providers/poyo/seedance26";
import { textAutoHeld } from "./providers/poyo/text-auto";
// The key-level holds of a G7 text-to-video key: no documented frame, no Save bound or one Siluet
// cannot read, or an example output Gallery cannot save. Coverage, the queue rows and the picker
// read this one resolver, so they cannot disagree on which reason a person reads first. A held
// cell on a key that offers other cells is a cell item, not a hold.

import type { FrameRecords } from "../../src/lib/server/providers/poyo/catalog/frames/evidence";
import { firstFrameFramingFor } from "../../src/lib/server/providers/poyo/catalog/frames/first-frame";
import { museFrames } from "../../src/lib/server/providers/poyo/catalog/frames/stated-frames";
import { codecReason } from "../../src/lib/server/providers/poyo/catalog/frames/tiers";
import {
	type CellVerdict,
	cellVerdict,
} from "../../src/lib/server/providers/poyo/catalog/frames/verdict";
import { exampleContainerReview } from "../../src/lib/server/providers/poyo/example-containers";
import { measuredSaveFor } from "../../src/lib/server/providers/poyo/measured-saves";
import {
	type TextFrameAllowance,
	textFrameCell,
	textFrameModel,
} from "../../src/lib/server/providers/poyo/text-frame-qualification";
import { optionClass, videoQualifiedClasses } from "../../src/lib/shared/media-catalog/eligibility";
import { isFrameOperation } from "../../src/lib/shared/media-catalog/frame-roles";
import { happyWanFrame } from "../../src/lib/shared/media-catalog/happywan";
import { isPoyoHappyWan } from "../../src/lib/shared/media-catalog/poyo-happywan";
import type { Cell, HeldCell, OfferedCells } from "../../src/lib/shared/video-studio/cells";
import { frameFields } from "../../src/lib/shared/video-studio/frame-geometry";
import { assignment } from "./assignment";
import type { DerivedOption, DerivedRow } from "./derive";
import { excludedOn, narrowedDomain, operationOptions } from "./domains";
import pageReviews from "./sources/page-reviews.json";

/** A container's name as a person reads it; any other reads as its extension in capitals. */
const containerNames: Record<string, string> = { webm: "WebM" };

/** What a person reads for each hold. */
export const holdSentences = {
	frame: "Poyo.ai does not document this model's video frame size",
	save: "Poyo.ai documents no maximum duration for Save",
	/** A duration Poyo.ai documents in a schema form Siluet does not read (31c3c39: HappyWan's anyOf). */
	duration: "Poyo.ai's duration schema uses a form Siluet does not read yet",
	/**
	 * Gallery saves MP4 alone (D6), so a model page's example in another container holds the key,
	 * unless a reviewed rule finds no documentation states that container (`liftedExample`), and so
	 * does an example that names no file (G8b: `vidu-q4`'s held page).
	 */
	output: (container: string) =>
		container === "none"
			? "Poyo.ai's example output for this model names no file"
			: `Poyo.ai's example output for this model is ${containerNames[container] ?? container.toUpperCase()}, which Gallery cannot save yet`,
} as const;
/**
 * The classes G7 qualifies after T2: boolean and optional `seed` (T8) and free text (T9). They
 * never count as a held key's blocker, so its W or R state does not move when they qualify.
 */
export const g7Classes: readonly string[] = ["boolean", "optional seed", "free text"];

/** A video option's class: an optional `seed` is its own class on this family. */
export const videoClass = (option: DerivedOption, row: DerivedRow, operation: string) =>
	option.field === "seed"
		? "optional seed"
		: optionClass({ ...option, domain: narrowedDomain(row, option, operation) });

/** The options one operation sends: no gap, no fixed count, not excluded on the operation. */
export function sentOptions(row: DerivedRow, operation: string) {
	const excluded = excludedOn(row, operation);
	return operationOptions(row, operation).filter(
		(option) => option.kind !== "count" && !option.gap && !excluded.has(option.field),
	);
}

/** The frame-bearing fields one operation sends, each with its narrowed values. */
export function frameOptions(row: DerivedRow, operation: string) {
	return sentOptions(row, operation)
		.filter((option) => (frameFields as readonly string[]).includes(option.field))
		.map((option) => ({ option, values: narrowedDomain(row, option, operation).values ?? [] }))
		.filter(({ values }) => values.length);
}

/**
 * Every frame cell of one operation: one value of each frame-bearing field, a case-only alias
 * counted once (`1080P` is `1080p`). A row without a frame field has one empty cell.
 */
export function frameCells(row: DerivedRow, operation: string) {
	const fields = frameOptions(row, operation);
	let cells: { cell: Cell; aliases: Cell }[] = [{ cell: {}, aliases: {} }];
	for (const { option, values } of fields) {
		const groups = new Map<string, Json[]>();
		for (const value of values) {
			const key = String(value).toLowerCase();
			groups.set(key, [...(groups.get(key) ?? []), value as Json]);
		}
		cells = cells.flatMap(({ cell, aliases }) =>
			[...groups.values()].map(([value, alias]) => ({
				cell: { ...cell, [option.field]: value as string | number | boolean },
				aliases:
					alias === undefined
						? aliases
						: { ...aliases, [option.field]: alias as string | number | boolean },
			})),
		);
	}
	return { fields: fields.map(({ option }) => option.field), cells };
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Each cell of one text-to-video key with its verdict. */
export function cellVerdicts(row: DerivedRow, operation: string, records?: FrameRecords) {
	const { fields, cells } = frameCells(row, operation);
	if (textAutoHeld(row, operation, records?.bounds)) records = { ...records, bounds: [] };
	records = withFrameAuto(row, operation, records);
	return {
		fields,
		cells: cells.map(({ cell, aliases }) => ({
			cell,
			aliases,
			verdict: cellVerdict(row.model, cell, records, operation),
		})),
	};
}

/**
 * One text-to-video key's offered and held cells, read from its frame verdicts: a cell within the
 * caps is offered, a stated frame over them is pending with the envelope, a codec D6 refuses is
 * pending, and an undocumented frame is unknown with question 11.
 */
export function videoCells(
	row: DerivedRow,
	operation: string,
	records?: FrameRecords,
	allowances: readonly TextFrameAllowance[] = [],
): OfferedCells {
	const { fields, cells } = cellVerdicts(row, operation, records);
	const key = { provider: "poyo", model: row.model, route: row.route, operation };
	const model = textFrameModel(key);
	// When the ratio is omitted, Poyo.ai can choose any of the six presets.
	if (row.model === "muse-video-2" && operation === "first-frame-to-video") {
		const complete =
			cells.length === museFrames.length &&
			museFrames.every(([ratio, width, height]) =>
				cells.some(
					({ cell, verdict }) =>
						cell.aspect_ratio === ratio &&
						cell.resolution === "720p" &&
						verdict.state === "offered" &&
						"frame" in verdict &&
						verdict.basis.kind === "stated" &&
						verdict.frame.width === width &&
						verdict.frame.height === height,
				),
			);
		if (!complete)
			return {
				fields,
				offered: [],
				held: cells.map(({ cell }) => ({
					cell,
					state: "unknown",
					reason: "Muse Video 2 frame evidence changed",
					question: 11,
				})),
			};
	}
	// One HappyWan contract covers the fixed frames and Adaptive together. A lost
	// operation note or changed frame must not leave an Adaptive-only operation.
	if (isPoyoHappyWan(key)) {
		const qualified = cells.every(({ cell, verdict }) => {
			if (cell.aspect_ratio === "adaptive")
				return (
					verdict.state === "unknown" && ["480p", "720p", "1080p"].includes(String(cell.resolution))
				);
			if (
				(verdict.state !== "offered" && verdict.state !== "envelope") ||
				!("frame" in verdict) ||
				verdict.basis.kind !== "stated"
			)
				return false;
			const frame = happyWanFrame({ resolution: cell.resolution, ratio: cell.aspect_ratio });
			return frame?.width === verdict.frame.width && frame?.height === verdict.frame.height;
		});
		const choices = cells.map(({ cell }) => cell);
		const distinct = new Set(
			choices.map(({ resolution, aspect_ratio }) => `${resolution}:${aspect_ratio}`),
		);
		return qualified && choices.length === 21 && distinct.size === 21
			? { fields, offered: choices, held: [] }
			: {
					fields,
					offered: [],
					held: choices.map((cell) => ({
						cell,
						state: "unknown",
						reason: "HappyWan frame evidence changed",
						question: 11,
					})),
				};
	}
	const offered = ({ cell, verdict }: (typeof cells)[number]) => {
		if (verdict.state === "offered") return true;
		if (!model || verdict.state !== "envelope") return false;
		const frame = textFrameCell(model, cell);
		return (
			frame !== undefined &&
			allowances.includes(frame.id) &&
			frame.width === verdict.frame.width &&
			frame.height === verdict.frame.height
		);
	};
	const alias = (aliases: Cell) => (Object.keys(aliases).length ? { aliases } : {});
	return {
		fields,
		offered: cells.filter(offered).map(({ cell }) => cell),
		held: cells
			.filter((entry) => !offered(entry))
			.flatMap(({ cell, aliases, verdict }): HeldCell[] =>
				verdict.state === "offered"
					? []
					: verdict.state === "unknown"
						? [
								{
									cell,
									state: "unknown",
									reason: verdict.reason,
									question: verdict.question,
									...alias(aliases),
								},
							]
						: verdict.state === "codec"
							? [{ cell, state: "pending", reason: verdict.reason, ...alias(aliases) }]
							: [
									{
										cell,
										state: "pending",
										reason: verdict.reason,
										envelope: true,
										...alias(aliases),
									},
								],
			),
	};
}

/**
 * The duration option one operation would send but cannot, because its schema uses a construct
 * Siluet does not read, or undefined. Its bound is documented, so it is no Save hold's absence.
 */
const unreadDuration = (row: DerivedRow, operation: string) =>
	row.options.find(
		(option) =>
			option.field === "duration" &&
			option.kind === "construct" &&
			!excludedOn(row, operation).has(option.field),
	);

/**
 * A reviewed measured Save limit for one operation with no duration field whose documentation
 * states no output length (owner decisions, 2026-12-10), or null. A documented maximum always
 * comes first, and a row with any duration field never takes one.
 */
export const measuredSave = (row: DerivedRow, operation: string) =>
	measuredSaveFor(
		{
			model: row.model,
			catalog: row.catalog,
			durationField: row.options.some((option) => option.field === "duration"),
		},
		operation,
	);

/** The longest output one operation documents, in whole seconds, or null without one. */
export function saveSeconds(row: DerivedRow, operation: string) {
	const duration = sentOptions(row, operation).find((option) => option.field === "duration");
	if (!duration) return null;
	const domain = narrowedDomain(row, duration, operation);
	const numbers = domain.values?.filter((value): value is number => typeof value === "number");
	if (numbers?.length) return Math.max(...numbers);
	return domain.maximum ?? null;
}

export type Holds = { readonly frame?: string; readonly save?: string; readonly output?: string };

/**
 * Whether a key is G7's, G8's or G8b's: holds apply to text-to-video, the frame operations and the
 * reference modes alone.
 */
const ownsKey = (row: DerivedRow, operation: string) =>
	["G7", "G8", "G8b"].includes(
		assignment({ provider: "poyo", model: row.model, route: row.route, operation }, row.d4.d4),
	);

/**
 * A G7 key's holds: a frame hold when no cell has a documented frame, a Save hold when no Save
 * bound is documented, and an output hold when the bound model page's example output is not an
 * MP4, the only container Gallery saves. Each carries its plain sentence.
 */
export function holds(row: DerivedRow, operation: string, records?: FrameRecords): Holds {
	if (row.media !== "video" || !ownsKey(row, operation)) return {};
	// Frame-held: no cell is offered because every frame cell is undocumented. On a frame operation
	// or a reference mode a codec D6 refuses does not lift the hold from the other cells (G8, G8b:
	// seedance-2 and seedance-2.5).
	const { offered, held } = videoCells(row, operation, records);
	const documented =
		isFrameOperation(operation) || operation === "reference-to-video"
			? held.filter((cell) => cell.reason !== codecReason)
			: held;
	const undocumented =
		!offered.length &&
		documented.length > 0 &&
		documented.every((cell) => cell.state === "unknown");
	const container = row.examples?.[operation];
	return {
		...(undocumented && {
			frame:
				seedance26(row.model)?.frameHold(operation) ??
				firstFrameFramingFor(row.model, operation)?.hold ??
				holdSentences.frame,
		}),
		...(saveSeconds(row, operation) === null &&
			measuredSave(row, operation) === null && {
				save: unreadDuration(row, operation) ? holdSentences.duration : holdSentences.save,
			}),
		...(container &&
			container !== "mp4" &&
			!liftedExample(row, operation) && { output: holdSentences.output(container) }),
	};
}

/** The model page digest Siluet pins now for a URL, from the reviewed page records. */
const pinnedPage = (url: string) => pageReviews.pages.find((page) => page.url === url)?.sha256;

/**
 * The review that lifts an operation's example-output hold, or undefined: an example file is not a
 * container statement (owner decisions, 2026-12-10), so where no documentation states the example's
 * container, a review bound to the model page's pinned digest, with a maker's source or a check
 * that covers the operation, lets the key go on. A re-pinned page holds the key again until a
 * review reads it. Gallery still saves only a complete MP4.
 */
export function liftedExample(row: DerivedRow, operation: string) {
	const container = row.examples?.[operation];
	if (!container || container === "mp4" || container === "none") return undefined;
	return exampleContainerReview(row.model, operation, container, pinnedPage);
}

/**
 * The first hold's sentence, or undefined. An example output Gallery cannot save is read first
 * (G8b): a WebM key reports WebM, though its frame is undocumented too.
 */
export const firstHold = (held: Holds) => held.output ?? held.frame ?? held.save;

/**
 * The blockers that keep a held key R rather than W: the row's or the operation's own pending
 * reasons, a duration in a schema form Siluet does not read, or a class G7 never qualifies among
 * the options the request would send.
 */
export function countingBlockers(row: DerivedRow, operation: string) {
	const duration = unreadDuration(row, operation);
	return [
		...row.pending,
		...(row.operationPending?.[operation] ?? []),
		...(duration?.gap ? [`duration ${duration.gap.reason}`] : []),
		...sentOptions(row, operation)
			.filter((option) => option.field !== "prompt")
			.map((option) => videoClass(option, row, operation))
			.filter((name) => !videoQualifiedClasses().includes(name) && !g7Classes.includes(name))
			.map((name) => `class not yet qualified: ${name}`),
	];
}

export type { CellVerdict };
