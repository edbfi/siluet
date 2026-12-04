// The compact format of the browser's catalog projections: what `tabulate` writes and
// `expandRows` reads. This comment is the format's only definition.
//
// A projection keeps its other top-level fields (`revision`, `publishedAt`) and adds two optional
// ones beside `rows`:
// - `shared`: a property every row has. A plain-object value is a default each row's own object
//   extends; any other value is a default a row's equal value leaves out.
// - `tables`: for a repeated property, the distinct values in order of first use. A row writes
//   one index into its table, or for an array, the index of each item.
//
// `expandRows({ shared = {}, tables = {}, rows })` returns one new object per encoded row `r`,
// with the own keys of `shared` and `r` in UTF-16 code-unit order (the order `canonicalJson`
// writes). Each property `p` takes:
// 1. `r` has `p` and `tables` has `p`: a number `n` gives `tables[p][n]`, and an array of numbers
//    gives the array of those entries.
// 2. `r` has `p` and `shared[p]` is a plain object (not null, not an array): a new object with the
//    fields of `shared[p]` and `r[p]` in code-unit order, each from `r[p]` when it has the field.
// 3. `r` has `p` otherwise: `r[p]` as written.
// 4. Only `shared` has `p`: `shared[p]`, by reference.
// Only top-level row properties resolve: never a value copied from `shared`, never a nested one.
// "Has" is `Object.hasOwn`. Expanded rows share table entries and `shared` values by reference.
//
// A projection with one provider states it once: `shared.key = { provider, route }` on queue rows.
// Picker rows carry no provider yet; the first to need one states it as `shared.provider`. A
// repeated property goes in `tables`; a property that is constant or a default across rows goes
// in `shared`; never both.
import { canonicalJson } from "./canonical";

/** A projection's rows as `tabulate` writes them, beside their optional `shared` and `tables`. */
export type Tabulated = {
	readonly rows: readonly Readonly<Record<string, unknown>>[];
	readonly shared?: Readonly<Record<string, unknown>>;
	readonly tables?: Readonly<Record<string, readonly unknown[]>>;
};

type Plain = Record<string, unknown>;

const isPlain = (value: unknown): value is Plain =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const keysOf = (...objects: Plain[]) =>
	[...new Set(objects.flatMap((object) => Object.keys(object)))].sort((a, b) =>
		a < b ? -1 : a > b ? 1 : 0,
	);

/** Each row of a compact projection, whole, in today's property order. */
export function expandRows<Row>({ shared = {}, tables = {}, rows }: Tabulated): Row[] {
	return rows.map((row) => {
		const expanded: Plain = {};
		for (const key of keysOf(shared, row)) {
			const value = row[key];
			const base = shared[key];
			if (!Object.hasOwn(row, key)) expanded[key] = base;
			else if (Object.hasOwn(tables, key))
				expanded[key] = Array.isArray(value)
					? value.map((index) => tables[key][index])
					: tables[key][value as number];
			else if (Object.hasOwn(shared, key) && isPlain(base)) {
				const own = value as Plain;
				expanded[key] = Object.fromEntries(
					keysOf(base, own).map((field) => [
						field,
						Object.hasOwn(own, field) ? own[field] : base[field],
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
 * Rows in the compact format: each `shared` property left out where a row equals it, and each
 * `tables` property written as indices into its table. The inverse of `expandRows` for rows in
 * canonical order; it throws on any row `expandRows` could not restore exactly.
 */
export function tabulate(
	rows: readonly object[],
	{ shared = {}, tables = [] }: { shared?: Plain; tables?: readonly string[] } = {},
): Tabulated {
	checkValue(shared, "shared");
	for (const key of tables)
		if (Object.hasOwn(shared, key)) throw new Error(`${key} is both shared and tabled.`);
	const entries = new Map(tables.map((key) => [key, new Map<string, number>()]));
	const written: Record<string, unknown[]> = Object.fromEntries(tables.map((key) => [key, []]));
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
		for (const key of Object.keys(shared))
			if (!Object.hasOwn(row, key)) throw new Error(`rows[${index}] has no shared ${key}.`);
		for (const [key, value] of Object.entries(row)) {
			const base = shared[key];
			if (entries.has(key))
				out[key] = Array.isArray(value)
					? value.map((item) => indexOf(key, item))
					: indexOf(key, value);
			else if (!Object.hasOwn(shared, key)) out[key] = value;
			else if (isPlain(base)) {
				if (!isPlain(value) || Object.keys(base).some((field) => !Object.hasOwn(value, field)))
					throw new Error(`rows[${index}].${key} lacks a field of the shared ${key}.`);
				const own = Object.fromEntries(
					Object.entries(value).filter(
						([field, item]) =>
							!Object.hasOwn(base, field) || canonicalJson(item) !== canonicalJson(base[field]),
					),
				);
				if (Object.keys(own).length) out[key] = own;
			} else if (canonicalJson(value) !== canonicalJson(base)) out[key] = value;
		}
		return out;
	});
	const used = Object.fromEntries(Object.entries(written).filter(([, table]) => table.length));
	return {
		rows: encoded,
		...(Object.keys(shared).length && { shared }),
		...(Object.keys(used).length && { tables: used }),
	};
}
