import { expandQueueRows, type TabulatedQueue } from "./queue-fields-projection";
import type { ComposerCells, VideoComposerRow } from "./queue-row";

type CellValue = string | number | boolean;

type VideoCellTable = {
	readonly fields: readonly string[];
	readonly values: readonly CellValue[];
	/** Each entry stores field indices and all its cells' value indices in row order. */
	readonly rows: readonly (readonly [readonly number[], readonly number[]])[];
};

export type TabulatedVideoComposer = TabulatedQueue & { readonly cellTable?: VideoCellTable };

/** Encode offered combinations using one field and value dictionary for the projection. */
export function compactVideoCells(cells: readonly ComposerCells[]): VideoCellTable {
	for (const { fields, offered } of cells) {
		if (offered.length && !fields.length) throw new Error("Offered cells need named fields.");
		for (const row of offered) {
			for (const field of fields) {
				if (row[field] === undefined) throw new Error(`Missing offered cell field: ${field}`);
			}
		}
	}
	const fields = [...new Set(cells.flatMap((cell) => cell.fields))];
	const values = [
		...new Set(
			cells.flatMap((cell) =>
				cell.offered.flatMap((row) => cell.fields.map((field) => row[field])),
			),
		),
	];
	return {
		fields,
		values,
		rows: cells.map((cell) => [
			cell.fields.map((field) => fields.indexOf(field)),
			cell.offered.flatMap((row) => cell.fields.map((field) => values.indexOf(row[field]))),
		]),
	};
}

/** Restore offered cell objects in field order before expanding the queue rows. */
export function expandVideoComposerRows({
	cellTable,
	tables,
	...rows
}: TabulatedVideoComposer): VideoComposerRow[] {
	const cells = cellTable?.rows.map(([fieldIndices, valueIndices]) => {
		const fields = fieldIndices.map((index) => cellTable.fields[index]);
		const offered = Array.from(
			{ length: fields.length ? valueIndices.length / fields.length : 0 },
			(_, row) =>
				Object.fromEntries(
					fields.map((field, index) => [
						field,
						cellTable.values[valueIndices[row * fields.length + index]],
					]),
				),
		);
		return { fields, offered };
	});
	return expandQueueRows<VideoComposerRow>({
		...rows,
		tables: cells ? { ...tables, cells } : tables,
	});
}

/** Keep the key order bound by previously signed ToAPIs Reviews. */
export function expandToapisVideoComposerRows(projection: TabulatedVideoComposer) {
	return expandVideoComposerRows(projection).map(({ key, ...row }) => ({
		...row,
		key: {
			provider: key.provider,
			model: key.model,
			route: key.route,
			operation: key.operation,
		} as typeof key,
	}));
}
