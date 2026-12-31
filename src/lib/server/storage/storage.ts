import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { createSecrets } from "../crypto/seal";
import { type Directory, holdDirectory, unrecognized } from "./directory";
import { createKey, keyFile, readKey } from "./key-file";
import { DirectoryError } from "./private-directory";
import { schema } from "./schema";

export const databaseFile = "studio.db";

const exists = (path: string) =>
	lstat(path).then(
		() => true,
		() => false,
	);

/** Open the data directory. Recovery needs one that an owner has already set up. */
export async function openStorage(path: string, mode: "studio" | "recovery" = "studio") {
	const recovery = mode === "recovery";
	const held = await holdDirectory(path, { create: !recovery });
	try {
		return await openDatabase(held, recovery);
	} catch (error) {
		held.release();
		throw error;
	}
}

/** Open the database in a directory that this process holds. Closing it releases the directory. */
async function openDatabase({ id, path: directory, release }: Directory, recovery: boolean) {
	let client: Awaited<ReturnType<typeof connect>> | undefined;
	try {
		const keyPath = join(directory, keyFile);
		const database = join(directory, databaseFile);
		let key = await readKey(keyPath);
		// The database comes before the key, so a key without one means that it was lost.
		const lost = () =>
			new DirectoryError(`${database} is missing. Restore the whole directory from a backup.`);
		if (key && !(await exists(database))) throw lost();
		client = await connect(database, { timeout: 500 });
		const db = drizzle({ client });
		const ready = await db.get(
			sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='installation'`,
		);
		if (!ready && key) throw lost();
		if (!ready)
			await db.transaction(async (tx) => {
				for (const statement of schema) await tx.run(sql.raw(statement));
				await tx.run(sql`INSERT INTO installation VALUES (1, ${id})`);
			});
		const row = await db.get<{ id: string; owned: number }>(
			sql`SELECT id, EXISTS (SELECT 1 FROM owner) AS owned FROM installation`,
		);
		if (row?.id !== id) throw unrecognized(directory);
		if (!row.owned && recovery)
			throw new DirectoryError(
				"This studio has no owner yet. Start Siluet and open its setup URL.",
			);
		if (!key && !row.owned) key = await createKey(directory, keyPath);
		if (!key) throw new DirectoryError(`${keyPath} is missing. Restore it from your backup.`);

		// One connection, so work that arrives during a transaction waits for it to end.
		let tail: Promise<unknown> = Promise.resolve();
		function use<T>(work: (connection: typeof db) => Promise<T>) {
			const result = tail.then(() => work(db));
			tail = result.catch(() => {});
			return result;
		}
		const opened = client;
		let closing: Promise<void> | undefined;
		return {
			id,
			directory,
			secrets: createSecrets(key, id),
			use,
			transaction: <T>(
				work: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>,
			) => use((connection) => connection.transaction(work, { behavior: "immediate" })),
			close() {
				closing ??= use(async () => {
					await opened.close();
					release();
				});
				return closing;
			},
		};
	} catch (error) {
		await client?.close().catch(() => {});
		throw error;
	}
}

export type Storage = Awaited<ReturnType<typeof openDatabase>>;
export type Connection = Parameters<Parameters<Storage["use"]>[0]>[0];
export type Transaction = Parameters<Parameters<Storage["transaction"]>[0]>[0];
