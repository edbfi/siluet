// The frame cells a video key offers and the ones it holds (G14 §8 test 7). The composer, the
// validator and coverage read the same list: a cell is one value of each frame-bearing field. A
// rectangular key offers the cross product of its fields and holds none.

export type Cell = Readonly<Record<string, string | number | boolean>>;

/** A held cell: pending (with the envelope, or a codec D6 refuses) or unknown with its question. */
export type HeldCell =
	| {
			readonly cell: Cell;
			readonly state: "pending";
			readonly reason: string;
			readonly envelope?: true;
			/** Case-only aliases this held cell also covers, such as `1080P` beside `1080p`. */
			readonly aliases?: Cell;
	  }
	| {
			readonly cell: Cell;
			readonly state: "unknown";
			readonly reason: string;
			readonly question: number;
			readonly aliases?: Cell;
	  };

export type OfferedCells = {
	readonly fields: readonly string[];
	readonly offered: readonly Cell[];
	readonly held: readonly HeldCell[];
};

const same = (value: unknown, other: unknown) =>
	typeof value === "string" && typeof other === "string"
		? value.toLowerCase() === other.toLowerCase()
		: value === other;

/** Whether two cells name the same values of the given fields; a case-only alias matches. */
export const sameCell = (fields: readonly string[], a: Cell, b: Cell) =>
	fields.every((field) => same(a[field], b[field]));

/**
 * Whether a draft's values form an offered cell; a key without cells offers every combination.
 * The browser's cells omit the held list, which never names an offered cell.
 */
export function offersCell(
	cells: (Pick<OfferedCells, "fields" | "offered"> & { held?: OfferedCells["held"] }) | undefined,
	draft: Readonly<Record<string, unknown>>,
) {
	if (!cells) return true;
	const cell = Object.fromEntries(cells.fields.map((field) => [field, draft[field]])) as Cell;
	return (
		cells.offered.some((offered) => sameCell(cells.fields, offered, cell)) &&
		!(cells.held ?? []).some((held) => sameCell(cells.fields, held.cell, cell))
	);
}

/** The cross product of a rectangular key's per-field values: every cell offered, none held. */
export function rectangular(
	fields: Readonly<Record<string, readonly (string | number | boolean)[]>>,
) {
	let offered: Cell[] = [{}];
	for (const [field, values] of Object.entries(fields))
		offered = offered.flatMap((cell) => values.map((value) => ({ ...cell, [field]: value })));
	return { fields: Object.keys(fields), offered, held: [] } satisfies OfferedCells;
}
