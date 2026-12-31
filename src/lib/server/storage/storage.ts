import { stat } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { deriveKey } from "../crypto/derive";
import { createSecrets } from "../crypto/seal";
import type { Directory } from "./directory";
import { DirectoryError } from "./private-directory";
import { schema } from "./schema";

/** Holds the database and its log of recent changes, which are never moved or copied apart. */
export const databaseFolder = "database";
const databaseFile = "studio.db";

/** The database in `folder`. The key opens every page of it and of its log. */
async function connectTo(folder: string, id: string, master: Buffer, isNew: boolean) {
	const key = deriveKey(master, id, "database");
	const client = await connect(join(folder, databaseFile), {
		timeout: 500,
		fileMustExist: !isNew,
		encryption: { cipher: "aes256gcm", hexkey: key.toString("hex") },
	}).finally(() => key.fill(0));
	try {
		// Turso writes what it sorts to $TMPDIR, unencrypted, unless it keeps it in memory.
		await client.exec("PRAGMA temp_store=MEMORY");
		const mode = await (await client.prepare("PRAGMA temp_store")).get();
		if (mode?.temp_store !== 2) throw new Error("Turso would write temporary files.");
		return client;
	} catch (error) {
		await client.close();
		throw error;
	}
}
type Client = Awaited<ReturnType<typeof connectTo>>;
const wrap = (client: Client) => drizzle({ client });
export type Connection = ReturnType<typeof wrap>;
export type Transaction = Parameters<Parameters<Connection["transaction"]>[0]>[0];

/** Move every change from the log into the database, so an empty log says that it was closed. */
async function closeWhole(client: Client) {
	await client.exec("PRAGMA wal_checkpoint(TRUNCATE)").catch(() => {});
	await client.close();
}

/** Make the database of a new studio in an empty folder. `fill` writes its first rows. */
export async function createDatabase<T>(
	folder: string,
	id: string,
	master: Buffer,
	fill: (tx: Transaction) => Promise<T>,
) {
	const client = await connectTo(folder, id, master, true);
	try {
		return await wrap(client).transaction(async (tx) => {
			for (const statement of schema) await tx.run(sql.raw(statement));
			return fill(tx);
		});
	} finally {
		await closeWhole(client);
	}
}

/** Open the studio's database with its master key. This overwrites the key when it closes or fails. */
export async function openStorage(
	{ id, path: directory }: Pick<Directory, "id" | "path">,
	master: Buffer,
) {
	const folder = join(directory, databaseFolder);
	const log = await stat(join(folder, `${databaseFile}-wal`)).catch(() => null);
	let client: Client | undefined;
	let db: Connection;
	try {
		client = await connectTo(folder, id, master, false);
		db = wrap(client);
		// After an unclean stop. Turso does not notice by itself when pages have changed places.
		if (log?.size) {
			const found = await db.all<{ integrity_check: string }>(sql`PRAGMA integrity_check`);
			if (found.length !== 1 || found[0].integrity_check !== "ok") throw new Error("Damaged.");
		}
		if (!(await db.get(sql`SELECT 1 FROM owner`))) throw new Error("There is no owner.");
	} catch (cause) {
		master.fill(0);
		await client?.close().catch(() => {});
		throw new DirectoryError(
			`Siluet could not open the database in ${folder}. It may be damaged. Restore the whole directory from your backup.`,
			{ cause },
		);
	}

	// One connection, so work that arrives during a transaction waits for it to end.
	let tail: Promise<unknown> = Promise.resolve();
	function use<T>(work: (connection: Connection) => Promise<T>) {
		const result = tail.then(() => work(db));
		tail = result.catch(() => {});
		return result;
	}
	const opened = client;
	const fileKey = deriveKey(master, id, "files");
	let closing: Promise<void> | undefined;
	return {
		id,
		directory,
		secrets: createSecrets(master, id),
		/** Encrypts pictures, videos, previews and attachments. */
		fileKey,
		use,
		transaction: <T>(work: (tx: Transaction) => Promise<T>) =>
			use((connection) => connection.transaction(work, { behavior: "immediate" })),
		close() {
			closing ??= use(() => closeWhole(opened)).finally(() => {
				master.fill(0);
				fileKey.fill(0);
			});
			return closing;
		},
	};
}
export type Storage = Awaited<ReturnType<typeof openStorage>>;
