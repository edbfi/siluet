import { expandRows, type Tabulated, tabulate } from "./projection-tables";

/** A queue projection tabulates its field descriptors as well as the queue rows. */
export type TabulatedQueue = Tabulated & { readonly fieldTable?: Tabulated };

export function tabulateQueue(
	rows: readonly object[],
	{
		shared,
		tables = [],
		columnTables,
	}: {
		shared: Readonly<Record<string, unknown>>;
		tables?: readonly string[];
		columnTables?: Record<string, readonly string[]>;
	},
): TabulatedQueue {
	const { tables: rowTables, ...tabulated } = tabulate(rows, {
		shared,
		tables: ["fields", ...tables],
		columnTables,
		columns: true,
	});
	const { fields, ...otherTables } = rowTables ?? {};
	return {
		...tabulated,
		tables: otherTables,
		...(fields && {
			fieldTable: tabulate(fields as readonly object[], {
				tables: ["wire", "kind", "values", "preselect", "custom", "billedTier"],
				columns: true,
			}),
		}),
	};
}

/** Expand field descriptors before resolving each queue row's field references. */
export function expandQueueRows<Row>({ fieldTable, tables, ...rows }: TabulatedQueue): Row[] {
	return expandRows<Row>({
		...rows,
		tables: fieldTable ? { ...tables, fields: expandRows(fieldTable) } : tables,
	});
}
