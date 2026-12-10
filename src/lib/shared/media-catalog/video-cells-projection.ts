import { expandRows, type Tabulated } from "./projection-tables";
import type { ComposerCells, VideoComposerRow } from "./queue-row";

type CellValues = string | number | boolean;

/** A cell table writes each field name once and each offered cell as values in that order. */
type CompactCells = {
	readonly fields: readonly string[];
	readonly offered: readonly (readonly CellValues[])[];
};

export type TabulatedVideoComposer = Tabulated & { readonly fieldTable?: Tabulated };

/** Encode the offered combinations when generating the browser projection. */
export function compactVideoCells({ fields, offered }: ComposerCells): CompactCells {
	return { fields, offered: offered.map((cell) => fields.map((field) => cell[field])) };
}

/** Restore cell and field objects before expanding the shared row tables. */
export function expandVideoComposerRows(projection: TabulatedVideoComposer): VideoComposerRow[] {
	const { fieldTable, ...rowTable } = projection;
	const tables = { ...rowTable.tables };
	if (fieldTable) tables.fields = expandRows(fieldTable);
	const cells = tables.cells as readonly CompactCells[] | undefined;
	if (cells)
		tables.cells = cells.map(({ fields, offered }) => ({
			fields,
			offered: offered.map((values) =>
				Object.fromEntries(fields.map((field, index) => [field, values[index]])),
			),
		}));
	return expandRows<VideoComposerRow>({ ...rowTable, tables });
}
