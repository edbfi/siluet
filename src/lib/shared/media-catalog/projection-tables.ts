// The compact format of the browser's catalog projections: what `tabulate` writes and
// `expandRows` reads. Queue projections can also carry a fieldTable, restored by
// expandQueueRows in queue-fields-projection.ts. Video composer projections can carry a
// cellTable of field and value dictionaries with indices for each row, restored by
// expandVideoComposerRows in video-cells-projection.ts.
//
// A projection keeps its other top-level fields (`revision`, `publishedAt`) beside `rows`, and
// adds optional fields:
// - `shared`: a property every row has. A plain-object value is a default each row's own object
//   extends; any other value is a default a row's equal value leaves out.
// - `tables`: for a repeated property, the distinct values in order of first use. A row writes
//   one index into its table, or for an array, the index of each item.
// - `columnTables`: a `tables` entry whose values are themselves rows in the same format.
// - `columns`: the names of the rows' properties, those more rows write first. Each row is then an
//   array that writes its value for each column at the column's position; `null`, or no value at
//   the end, means the row has no such property. A column `p.f` is field `f` of the row's own
//   object for `p`, which `shared` holds as a plain object. Without `columns`, each row is an
//   object of its properties.
//
// `expandRows({ columns, shared = {}, tables = {}, rows })` returns one new object per encoded row
// `r`, with the own keys of `shared` and `r` in code-unit order (the order `canonicalJson`
// writes). First each column or property `c` of `r` resolves: `tables` has `c`, so a number `n`
// gives `tables[c][n]` and an array of numbers gives the array of those entries; otherwise its
// value as written. A column `p.f` then gives the field `f` of `r[p]`. Each property `p` takes:
// 1. `r` has `p` and `shared[p]` is a plain object (not null, not an array): a new object with the
//    fields of `shared[p]` and `r[p]` in code-unit order, each from `r[p]` when it has the field.
// 2. `r` has `p` otherwise: `r[p]` as resolved.
// 3. Only `shared` has `p`: `shared[p]`, by reference.
// Only a row's own values resolve: never a value copied from `shared`, never a nested one.
// "Has" is `Object.hasOwn`. Expanded rows share table entries and `shared` values by reference.
//
// A projection with one provider states it once: `shared.key = { provider, route }` on queue rows,
// and `shared.provider` on picker rows. A repeated property or column goes in `tables`; a property
// that is constant or a default across rows goes in `shared`; never both.
import { canonicalJson } from "./canonical";

/**
 * A projection's rows as `tabulate` writes them, beside their optional `shared` and `tables`. With
 * `columns`, each row is an array of its values in that column order; without, an object.
 */
export type Tabulated = {
	readonly columns?: readonly string[];
	readonly rows: readonly (Readonly<Record<string, unknown>> | readonly unknown[])[];
	readonly shared?: Readonly<Record<string, unknown>>;
	readonly tables?: Readonly<Record<string, readonly unknown[]>>;
	readonly columnTables?: Readonly<Record<string, Tabulated>>;
};

type Plain = Record<string, unknown>;

const isPlain = (value: unknown): value is Plain =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const keysOf = (...objects: Plain[]) =>
	[...new Set(objects.flatMap((object) => Object.keys(object)))].sort((a, b) =>
		a < b ? -1 : a > b ? 1 : 0,
	);

/** Each row of a compact projection, whole, in today's property order. */
export function expandRows<Row>({
	columns,
	shared = {},
	tables = {},
	columnTables,
	rows,
}: Tabulated): Row[] {
	const lookup = columnTables
		? {
				...tables,
				...Object.fromEntries(
					Object.entries(columnTables).map(([name, table]) => [name, expandRows(table)]),
				),
			}
		: tables;
	return rows.map((row) => {
		const own: Plain = {};
		const written: [string, unknown][] = columns
			? columns.flatMap((column, index) => {
					const value = (row as readonly unknown[])[index];
					return value == null ? [] : [[column, value]];
				})
			: Object.entries(row);
		for (const [name, value] of written) {
			const resolved = !Object.hasOwn(lookup, name)
				? value
				: Array.isArray(value)
					? value.map((index) => lookup[name][index])
					: lookup[name][value as number];
			const dot = columns ? name.indexOf(".") : -1;
			if (dot < 0) own[name] = resolved;
			else {
				const property = name.slice(0, dot);
				if (!Object.hasOwn(own, property)) own[property] = {};
				(own[property] as Plain)[name.slice(dot + 1)] = resolved;
			}
		}
		const expanded: Plain = {};
		for (const key of keysOf(shared, own)) {
			const value = own[key];
			const base = shared[key];
			if (!Object.hasOwn(own, key)) expanded[key] = base;
			else if (Object.hasOwn(shared, key) && isPlain(base)) {
				const fields = value as Plain;
				expanded[key] = Object.fromEntries(
					keysOf(base, fields).map((field) => [
						field,
						Object.hasOwn(fields, field) ? fields[field] : base[field],
					]),
				);
			} else expanded[key] = value;
		}
		return expanded as Row;
	});
}

/**
 * Throws on a value `canonicalJson` would drop, a key JavaScript would order first, or a
 * `__proto__` key, which `expandRows`' assignment would take as the prototype and drop.
 */
function checkValue(value: unknown, path: string) {
	if (value === undefined) throw new Error(`${path} is undefined.`);
	if (Array.isArray(value))
		for (const [index, item] of value.entries()) checkValue(item, `${path}[${index}]`);
	else if (isPlain(value))
		for (const [key, item] of Object.entries(value)) {
			if (/^(0|[1-9]\d*)$/.test(key)) throw new Error(`${path} has the integer-like key ${key}.`);
			if (key === "__proto__") throw new Error(`${path} has the key __proto__.`);
			checkValue(item, `${path}.${key}`);
		}
}

/**
 * Rows in the compact format: each `shared` property left out where a row equals it, each
 * `tables` or `columnTables` property written as indices into its table and, with `columns`, each
 * row as an array of its columns. `columnTables` names the inner columns to table for each table
 * of objects. The inverse of `expandRows` for rows in canonical order.
 */
export function tabulate(
	rows: readonly object[],
	{
		shared = {},
		tables = [],
		columns = false,
		columnTables = {},
	}: {
		shared?: Plain;
		tables?: readonly string[];
		columns?: boolean;
		columnTables?: Record<string, readonly string[]>;
	} = {},
): Tabulated {
	checkValue(shared, "shared");
	const tableNames = new Set([...tables, ...Object.keys(columnTables)]);
	for (const key of tableNames)
		if (Object.hasOwn(shared, key)) throw new Error(`${key} is both shared and tabled.`);
	const entries = new Map(Array.from(tableNames, (key) => [key, new Map<string, number>()]));
	const written: Record<string, unknown[]> = Object.fromEntries(
		Array.from(tableNames, (key) => [key, []]),
	);
	const indexOf = (key: string, value: unknown) => {
		const seen = entries.get(key) as Map<string, number>;
		const text = canonicalJson(value);
		if (!seen.has(text)) seen.set(text, written[key].push(value) - 1);
		return seen.get(text) as number;
	};
	const encoded = rows.map((original, index) => {
		const row = original as Plain;
		checkValue(row, `rows[${index}]`);
		const out: Plain = {};
		const put = (name: string, value: unknown) => {
			if (columns && value === null && !entries.has(name))
				throw new Error(`rows[${index}].${name} is null, which a column reads as absent.`);
			out[name] = !entries.has(name)
				? value
				: Array.isArray(value)
					? value.map((item) => indexOf(name, item))
					: indexOf(name, value);
		};
		for (const key of Object.keys(shared))
			if (!Object.hasOwn(row, key)) throw new Error(`rows[${index}] has no shared ${key}.`);
		for (const [key, value] of Object.entries(row)) {
			if (columns && key.includes("."))
				throw new Error(`rows[${index}] has the key ${key}, which a column reads as a field.`);
			const base = shared[key];
			if (!Object.hasOwn(shared, key)) put(key, value);
			else if (isPlain(base)) {
				if (!isPlain(value) || Object.keys(base).some((field) => !Object.hasOwn(value, field)))
					throw new Error(`rows[${index}].${key} lacks a field of the shared ${key}.`);
				const own = Object.fromEntries(
					Object.entries(value).filter(
						([field, item]) =>
							!Object.hasOwn(base, field) || canonicalJson(item) !== canonicalJson(base[field]),
					),
				);
				if (columns) for (const [field, item] of Object.entries(own)) put(`${key}.${field}`, item);
				else if (Object.keys(own).length) out[key] = own;
			} else if (canonicalJson(value) !== canonicalJson(base)) put(key, value);
		}
		return out;
	});
	const used = Object.fromEntries(Object.entries(written).filter(([, table]) => table.length));
	const nested = Object.fromEntries(
		Object.entries(columnTables).flatMap(([name, tables]) => {
			const values = used[name];
			if (!values) return [];
			if (!values.every(isPlain)) throw new Error(`${name} must contain only objects.`);
			delete used[name];
			return [[name, tabulate(values, { columns: true, tables })]];
		}),
	);
	// The columns most rows write come first, so a row ends before the columns it leaves out.
	const counts = new Map<string, number>();
	for (const row of encoded)
		for (const name of Object.keys(row)) counts.set(name, (counts.get(name) ?? 0) + 1);
	const names = keysOf(...encoded).sort(
		(a, b) => (counts.get(b) as number) - (counts.get(a) as number),
	);
	return {
		...(columns && { columns: names }),
		rows: columns
			? encoded.map((row) => {
					const values = names.map((name) => (Object.hasOwn(row, name) ? row[name] : null));
					while (values.length && values[values.length - 1] === null) values.pop();
					return values;
				})
			: encoded,
		...(Object.keys(shared).length && { shared }),
		...(Object.keys(used).length && { tables: used }),
		...(Object.keys(nested).length && { columnTables: nested }),
	};
}
