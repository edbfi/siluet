import { expandRows, type Tabulated } from "./projection-tables";
import type { ComposerCells, VideoComposerRow } from "./queue-row";

/** A cell table writes each field name once and each offered cell as values in that order. */
type CellValues = string | number | boolean;
type CompactCells = {
	readonly fields: readonly string[];
	readonly offered: readonly (readonly CellValues[])[];
};

export function compactVideoCells({ fields, offered }: ComposerCells): CompactCells {
	return { fields, offered: offered.map((cell) => fields.map((field) => cell[field])) };
}

export function expandVideoComposerRows(projection: Tabulated): VideoComposerRow[] {
	const tables = projection.tables;
	const cells = tables?.cells as readonly CompactCells[] | undefined;
	return expandRows<VideoComposerRow>({
		...projection,
		tables: cells && {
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
