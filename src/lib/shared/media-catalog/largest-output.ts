// Which value a row's resolution or size field starts on (G16): its largest offered tier that
// Siluet can verify, at the preselected ratio where that tier offers it, otherwise the closest.
// Pure: the deriver ranks with it, the composers' fallbacks and G15's filter read the same rules.
import { combinationApplies, refusedBy } from "./combination";
import type { QueueCombination } from "./queue-row";
import { sameDistance } from "./ratio-match";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * The cells a tier is verified at, by tier value, when its documented size is bound to them:
 * `{"8K": {"size": ["1:1"]}}` verifies Kling 4.0's 8K at `1:1` only. The deriver projects it on
 * the tier field. C2 binds the projected settings in its own digest.
 */
export type VerifiedTiers = Readonly<Record<string, Readonly<Record<string, readonly Json[]>>>>;

/** What the ranking reads of one field. */
export type RankedField = {
	readonly wire: string;
	readonly kind: string;
	readonly values?: readonly Json[];
	readonly verified?: VerifiedTiers;
};

/** What the ranking reads of one row: its fields, combinations and any offered cells. */
export type RankedRow = {
	readonly fields: readonly RankedField[];
	readonly combinations?: readonly QueueCombination[];
	readonly cells?: { readonly fields: readonly string[]; readonly offered: readonly Json[] };
};

/**
 * A value's rank, or null when no number it states ranks it. A tier label ranks by its nominal
 * long edge (`NK` is N × 1,024 px, `Np` is N × 16/9 at 16:9), so `1080p < 2k < 1440p < 4k < 8K`
 * and `0.5K < 1K < … < 8K` form one order; a pixel area ranks by area. The two kinds never
 * compare.
 */
export type TierRank =
	| { readonly kind: "label"; readonly rank: number }
	| { readonly kind: "area"; readonly rank: number; readonly ratio: number };

const label = /^(\d+(?:\.\d+)?)([kp])$/i;
const area = /^(\d+)[x*](\d+)$/i;
const ratioPreset = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/;

export function tierRank(value: unknown): TierRank | null {
	if (typeof value !== "string") return null;
	const tier = label.exec(value);
	if (tier) {
		const n = Number(tier[1]);
		return { kind: "label", rank: tier[2].toLowerCase() === "k" ? n * 1024 : (n * 16) / 9 };
	}
	const pixels = area.exec(value);
	if (!pixels) return null;
	const [width, height] = [Number(pixels[1]), Number(pixels[2])];
	return width && height ? { kind: "area", rank: width * height, ratio: width / height } : null;
}

/** A value's width-to-height ratio: a `W:H` preset or a pixel size; null for `auto` and tiers. */
export function ratioOf(value: unknown) {
	if (typeof value !== "string") return null;
	const preset = ratioPreset.exec(value);
	if (preset) return Number(preset[2]) ? Number(preset[1]) / Number(preset[2]) : null;
	const ranked = tierRank(value);
	return ranked?.kind === "area" ? ranked.ratio : null;
}

/** The ranked values of an enum field, all of one rank kind: the kind of its first ranked value. */
export function rankedValues(field: Pick<RankedField, "kind" | "values">) {
	if (field.kind !== "enum") return [];
	const ranked = (field.values ?? []).flatMap((value) => {
		const rank = tierRank(value);
		return rank ? [{ value, rank }] : [];
	});
	return ranked.filter(({ rank }) => rank.kind === ranked[0].rank.kind);
}

/** The row's tier field: the enum field with the most ranked values, or undefined. */
export function tierField<Field extends RankedField>(fields: readonly Field[]) {
	let best: Field | undefined;
	for (const field of fields)
		if (rankedValues(field).length > (best ? rankedValues(best).length : 0)) best = field;
	return best;
}

/** The enum field beside the tier field that names ratios (`16:9`), or undefined. */
function ratioField(fields: readonly RankedField[], tier: RankedField) {
	return fields.find(
		(field) =>
			field !== tier &&
			field.kind === "enum" &&
			(field.values ?? []).some((value) => ratioPreset.test(String(value))),
	);
}

/**
 * Whether the chosen options form a cell Siluet can verify: false only when the selected value of
 * a field has a `verified` entry and a sibling's value lies outside it.
 */
export function verifiedCell(
	row: Pick<RankedRow, "fields">,
	options: Readonly<Record<string, unknown>>,
) {
	return row.fields.every((field) => {
		const value = options[field.wire];
		if (!field.verified || typeof value !== "string" || !Object.hasOwn(field.verified, value))
			return true;
		return Object.entries(field.verified[value]).every(([wire, allowed]) =>
			allowed.includes(options[wire] as Json),
		);
	});
}

/**
 * Whether the selected tier of the row's tier field has a verified entry, and the value it
 * verifies for `wire` (G15): matching is skipped there, and a ratio the creator did not choose
 * returns to it. Null when the tier has no verified entry.
 */
export function verifiedRatio(
	fields: readonly RankedField[],
	options: Readonly<Record<string, unknown>>,
	wire: string,
): { readonly value: Json | undefined } | null {
	const tier = tierField(fields);
	const value = tier && options[tier.wire];
	if (!tier?.verified || typeof value !== "string" || !Object.hasOwn(tier.verified, value))
		return null;
	return { value: tier.verified[value][wire]?.[0] };
}

/** Whether a combination refuses the options, in either direction. */
const refused = (row: RankedRow, options: Readonly<Record<string, unknown>>) =>
	(row.combinations ?? []).some(
		(rule) =>
			combinationApplies(rule, options) &&
			Object.entries(rule.refuses).some(([wire, matches]) => refusedBy(matches, options[wire])),
	);

/** How far a value's ratio is from the target ratio, or Infinity when either has none. */
const distance = (value: unknown, target: number | null) => {
	const ratio = ratioOf(value);
	return ratio === null || target === null
		? Number.POSITIVE_INFINITY
		: Math.abs(Math.log(ratio / target));
};

/** Closer first; a tie under G15's rule (`sameDistance`), or two unknown distances, compare equal. */
const closer = (a: number, b: number) =>
	sameDistance(a, b) ? 0 : Number.isFinite(a) && a < b ? -1 : 1;

/**
 * Orders values by closeness in ratio to the preselect: the preselect itself first, then the
 * closest; a tie, or a preselect without a ratio, keeps schema order.
 */
function byRatio<Value>(
	values: readonly Value[],
	read: (value: Value) => unknown,
	preselect: unknown,
) {
	const target = ratioOf(preselect);
	return values
		.map((value, index) => ({
			value,
			index,
			same: read(value) === preselect,
			gap: distance(read(value), target),
		}))
		.sort((a, b) => Number(b.same) - Number(a.same) || closer(a.gap, b.gap) || a.index - b.index)
		.map(({ value }) => value);
}

/**
 * The options a row may start on, largest first: each ranked tier from the largest down, at the
 * preselected ratio where that tier offers it, otherwise the closest offered ratio. A video row's
 * candidates are its offered cells, so a held cell is never one. Each candidate is the given
 * options with the tier and ratio replaced; none is refused by a combination, in either
 * direction, and each passes `accepts`. Empty when the row has no tier field or leaves it out; a
 * ratio field the options leave out stays out.
 */
export function largestOffered(
	row: RankedRow,
	options: Readonly<Record<string, Json>>,
	accepts: (options: Readonly<Record<string, Json>>) => boolean = () => true,
): Record<string, Json>[] {
	const tier = tierField(row.fields);
	// A field the request leaves out (an optional one left empty) is never set here.
	if (!tier || !Object.hasOwn(options, tier.wire)) return [];
	const ranked = rankedValues(tier);
	const found = ratioField(row.fields, tier);
	const ratio = found && Object.hasOwn(options, found.wire) ? found : undefined;
	const rankOf = (value: unknown) => ranked.find((item) => item.value === value)?.rank.rank;
	// Tiers from the largest down; tied areas go to the value closest in ratio to the preselect.
	const tiers = byRatio(
		ranked.map(({ value }) => value),
		(value) => value,
		options[tier.wire],
	).sort((a, b) => (rankOf(b) ?? 0) - (rankOf(a) ?? 0));
	let candidates: Record<string, Json>[];
	if (row.cells) {
		const cells = row.cells.offered as Readonly<Record<string, Json>>[];
		candidates = tiers.flatMap((value) =>
			byRatio(
				cells.filter((cell) => cell[tier.wire] === value),
				(cell) => (ratio ? cell[ratio.wire] : undefined),
				ratio ? options[ratio.wire] : undefined,
			).map((cell) => ({ ...options, ...cell })),
		);
	} else {
		const ratios = ratio
			? byRatio(ratio.values ?? [], (value) => value, options[ratio.wire])
			: [undefined];
		candidates = tiers.flatMap((value) =>
			ratios.map((choice) => ({
				...options,
				[tier.wire]: value,
				...(ratio && { [ratio.wire]: choice as Json }),
			})),
		);
	}
	return candidates.filter((candidate) => !refused(row, candidate) && accepts(candidate));
}

/**
 * The allowed value of a tier field nearest its current value (G16, decision 4f): nearest by
 * position among the field's ranked values in rank order, a tie going to the larger. Undefined when
 * the current value is unranked or no ranked value is allowed; the caller then keeps its own rule.
 */
export function nearestTier(
	field: Pick<RankedField, "kind" | "values">,
	current: unknown,
	allowed: (value: Json) => boolean,
): Json | undefined {
	const ranked = rankedValues(field).sort((a, b) => a.rank.rank - b.rank.rank);
	const at = ranked.findIndex(({ value }) => value === current);
	if (at < 0) return undefined;
	let nearest: { value: Json; gap: number } | undefined;
	for (const [index, { value }] of ranked.entries()) {
		const gap = Math.abs(index - at);
		// Ranks ascend, so on a tie the later value is the larger.
		if (allowed(value) && (!nearest || gap <= nearest.gap)) nearest = { value, gap };
	}
	return nearest?.value;
}
