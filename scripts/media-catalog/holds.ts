// The key-level holds of a G7 text-to-video key: no documented frame, or no Save bound. Coverage,
// the queue rows and the picker read this one resolver, so they cannot disagree on which reason
// a person reads first. A held cell on a key that offers other cells is a cell item, not a hold.
import { optionClass, videoQualifiedClasses } from "../../src/lib/shared/media-catalog/eligibility";
import {
	type Cell,
	type CellVerdict,
	cellVerdict,
	type FrameRecords,
	frameFields,
} from "../../src/lib/shared/video-studio/frames";
import { assignment } from "./assignment";
import type { DerivedOption, DerivedRow } from "./derive";
import { excludedOn, narrowedDomain } from "./domains";

/** What a person reads for each hold. */
export const holdSentences = {
	frame: "Poyo.ai does not document this model's video frame size",
	save: "Poyo.ai documents no maximum duration for Save",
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
	return row.options.filter(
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
	let cells: Cell[] = [{}];
	for (const { option, values } of fields) {
		const seen = new Set<string>();
		const distinct = values.filter((value) => {
			const key = String(value).toLowerCase();
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
		cells = cells.flatMap((cell) =>
			distinct.map((value) => ({ ...cell, [option.field]: value as string | number | boolean })),
		);
	}
	return { fields: fields.map(({ option }) => option.field), cells };
}

/** Each cell of one text-to-video key with its verdict. */
export function cellVerdicts(row: DerivedRow, operation: string, records?: FrameRecords) {
	const { fields, cells } = frameCells(row, operation);
	return {
		fields,
		cells: cells.map((cell) => ({ cell, verdict: cellVerdict(row.model, cell, records) })),
	};
}

/** The longest output one operation documents, in whole seconds, or null without one. */
export function saveSeconds(row: DerivedRow, operation: string) {
	const duration = sentOptions(row, operation).find((option) => option.field === "duration");
	if (!duration) return null;
	const domain = narrowedDomain(row, duration, operation);
	const numbers = domain.values?.filter((value): value is number => typeof value === "number");
	if (numbers?.length) return Math.max(...numbers);
	return domain.maximum ?? null;
}

export type Holds = { readonly frame?: string; readonly save?: string };

/** Whether a key is G7's: holds apply to text-to-video alone, never a later slice's operation. */
const ownsKey = (row: DerivedRow, operation: string) =>
	assignment({ provider: "poyo", model: row.model, route: row.route, operation }, row.d4.d4) ===
	"G7";

/**
 * A G7 key's holds: a frame hold when no cell has a documented frame, and a Save hold when no
 * Save bound is documented. Each carries its plain sentence.
 */
export function holds(row: DerivedRow, operation: string, records?: FrameRecords): Holds {
	if (row.media !== "video" || !ownsKey(row, operation)) return {};
	const { cells } = cellVerdicts(row, operation, records);
	const undocumented = cells.every(({ verdict }) => verdict.state === "unknown");
	return {
		...(undocumented && { frame: holdSentences.frame }),
		...(saveSeconds(row, operation) === null && { save: holdSentences.save }),
	};
}

/** The first hold's sentence, or undefined. */
export const firstHold = (held: Holds) => held.frame ?? held.save;

/**
 * The blockers that keep a held key R rather than W: the row's or the operation's own pending
 * reasons, or a class G7 never qualifies among the options the request would send.
 */
export function countingBlockers(row: DerivedRow, operation: string) {
	return [
		...row.pending,
		...(row.operationPending?.[operation] ?? []),
		...sentOptions(row, operation)
			.filter((option) => option.field !== "prompt")
			.map((option) => videoClass(option, row, operation))
			.filter((name) => !videoQualifiedClasses.includes(name) && !g7Classes.includes(name))
			.map((name) => `class not yet qualified: ${name}`),
	];
}

export type { CellVerdict };
