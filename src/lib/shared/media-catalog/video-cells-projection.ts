import { expandRows, type Tabulated } from "./projection-tables";
import type { ComposerCells, VideoComposerRow } from "./queue-row";

type CellValues = string | number | boolean;

/** A cell table writes each field name once and each offered cell as values in that order. */
type CompactCells = {
	readonly fields: readonly string[];
	readonly offered: readonly (readonly CellValues[])[];
};

/** Encode the offered combinations when generating the browser projection. */
export function compactVideoCells({ fields, offered }: ComposerCells): CompactCells {
	return { fields, offered: offered.map((cell) => fields.map((field) => cell[field])) };
}

/** Restore cell objects in field order before expanding the shared row tables. */
export function expandVideoComposerRows(projection: Tabulated): VideoComposerRow[] {
	const tables = projection.tables;
	const cells = tables?.cells as readonly CompactCells[] | undefined;
	if (!cells) return expandRows<VideoComposerRow>(projection);
	return expandRows<VideoComposerRow>({
		...projection,
		tables: {
			...tables,
			cells: cells.map(({ fields, offered }) => ({
				fields,
				offered: offered.map((values) =>
					Object.fromEntries(fields.map((field, index) => [field, values[index]])),
				),
			})),
		},
	});
}
