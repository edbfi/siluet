import { sql } from "drizzle-orm";
import type { drizzle } from "drizzle-orm/tursodatabase/database";

type Database = Pick<ReturnType<typeof drizzle>, "all">;

export type TableStructure = {
	columns: Record<string, unknown>;
	order: string[];
	foreignKeys: unknown[];
	indexes: Record<string, unknown>;
	checks: string[];
};

/**
 * Every table's pragma-level structure: columns, foreign keys, indexes with their columns, and each
 * column's CHECK as Turso stores it. Turso re-serializes `image_job`'s DDL after `DROP COLUMN`, so
 * the DDL text is compared by clause, not byte for byte.
 */
export async function structure(db: Database) {
	const tables = await db.all<{ name: string; sql: string }>(
		sql`SELECT name, sql FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '__*' ORDER BY name`,
	);
	const result: Record<string, TableStructure> = {};
	for (const { name, sql: ddl } of tables) {
		const pragma = (query: string) => db.all<Record<string, unknown>>(sql.raw(query));
		const columns = await pragma(`PRAGMA table_info(${name})`);
		const indexes = await pragma(`PRAGMA index_list(${name})`);
		result[name] = {
			columns: Object.fromEntries(
				columns.map(({ name: column, type, notnull, dflt_value, pk }) => [
					column,
					{ type, notnull, dflt_value, pk },
				]),
			),
			order: columns.map((column) => String(column.name)),
			foreignKeys: (await pragma(`PRAGMA foreign_key_list(${name})`)).map(
				({ table, from, to }) => ({ table, from, to }),
			),
			indexes: Object.fromEntries(
				await Promise.all(
					indexes.map(async ({ name: index, unique }) => [
						index,
						{
							unique,
							columns: (await pragma(`PRAGMA index_info(${index})`)).map((info) => info.name),
						},
					]),
				),
			),
			checks: checks(ddl),
		};
	}
	return result;
}

/** Each CHECK clause of a table's DDL, with its whitespace normalized, in a stable order. */
export function checks(ddl: string) {
	const found: string[] = [];
	const text = ddl.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")");
	for (let at = text.search(/CHECK ?\(/i); at >= 0; ) {
		const open = text.indexOf("(", at);
		let depth = 0;
		let end = open;
		for (; end < text.length; end++) {
			if (text[end] === "(") depth++;
			if (text[end] === ")" && --depth === 0) break;
		}
		found.push(text.slice(open + 1, end).replace(/ ?(,|=|<|>) ?/g, "$1"));
		const next = text.slice(end).search(/CHECK ?\(/i);
		at = next < 0 ? -1 : end + next;
	}
	return found.sort();
}
