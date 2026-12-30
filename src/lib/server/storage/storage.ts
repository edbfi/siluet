import { Database } from "bun:sqlite";
import { constants } from "node:fs";
import { lstat, open, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { requireSupportedPlatform } from "../platform";
import { syncDirectory } from "./directory-sync";
import { DirectoryError, preparePrivateDirectory } from "./private-directory";
import { enhancerTables, schema, schemaId } from "./schema";
import { createKey, createSecrets, readKey, type Secrets } from "./secrets";

export const markerFile = "installation.id";
export const databaseFile = "studio.db";
export const keyFile = "studio.key";
export const lockFile = "studio.lock";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const schema010 = "d41cfdef2499ddfd";
const markerText = (id: string, version = schemaId) => `siluet ${version} ${id}\n`;

const unrecognized = (directory: string) =>
	new DirectoryError(
		`Siluet does not recognize the files in ${directory}. Another version of Siluet may have made them, so do not delete them. To start a new studio, set SILUET_DATA_DIR to an empty directory.`,
	);
const inUse = () => new DirectoryError("Siluet is already running with this data directory.");

/**
 * The installation ID in the directory's marker, or null for an empty directory. Anything else is
 * refused. This only reads, and runs before Siluet touches any other file there.
 */
async function readMarker(directory: string) {
	const names = await readdir(directory);
	if (!names.length) return null;
	if (!names.includes(markerFile)) throw unrecognized(directory);
	const file = await open(
		join(directory, markerFile),
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	).catch(() => {
		throw unrecognized(directory);
	});
	try {
		const bytes = Buffer.alloc(128);
		const { bytesRead } = await file.read(bytes);
		const text = bytes.toString("utf8", 0, bytesRead);
		const id = text.trimEnd().split(" ")[2] ?? "";
		const upgrade = text === markerText(id, schema010);
		if (!uuid.test(id) || (!upgrade && text !== markerText(id))) throw unrecognized(directory);
		return { id, upgrade };
	} catch {
		throw unrecognized(directory);
	} finally {
		await file.close();
	}
}

/** Held until the process closes it or exits, so only one process uses the directory. */
function acquireLock(directory: string) {
	const lock = new Database(join(directory, lockFile), { create: true });
	try {
		lock.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
		return lock;
	} catch {
		lock.close();
		throw inUse();
	}
}

const exists = (path: string) =>
	lstat(path).then(
		() => true,
		() => false,
	);

/** Open the data directory. Recovery needs one that an owner has already set up. */
export function openStorage(path: string, mode?: "studio"): Promise<Storage>;
export function openStorage(path: string, mode: Mode): Promise<Opened>;
export function openStorage(path: string, mode: Mode = "studio"): Promise<Opened> {
	return openDirectory(path, mode === "recovery");
}

async function openDirectory(path: string, recovery: boolean) {
	requireSupportedPlatform();
	const directory = await preparePrivateDirectory(path, { create: !recovery });
	const marked = await readMarker(directory);
	if (!marked && recovery)
		throw new DirectoryError(`There is no Siluet studio in ${directory}. Check SILUET_DATA_DIR.`);
	const id = marked?.id ?? crypto.randomUUID();
	if (!marked)
		await writeFile(join(directory, markerFile), markerText(id), {
			flag: "wx",
			mode: 0o600,
			flush: true,
		});

	const lock = acquireLock(directory);
	let client: Awaited<ReturnType<typeof connect>> | undefined;
	try {
		const keyPath = join(directory, keyFile);
		const database = join(directory, databaseFile);
		let key = await readKey(keyPath);
		// The key is written last, so a directory without one never finished being set up.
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
		if (!key && !recovery)
			throw new DirectoryError(
				`${keyPath} is missing. Restore it from your backup, or run bun run owner:recover to replace it and the secrets it protects.`,
			);

		if (marked?.upgrade) {
			// Commit before replacing the marker. If interrupted, the same CREATEs can run again.
			await db.transaction(async (tx) => {
				for (const statement of enhancerTables) await tx.run(sql.raw(statement));
			});
			const partial = join(directory, `${markerFile}.${crypto.randomUUID()}`);
			await writeFile(partial, markerText(id), { flag: "wx", mode: 0o600, flush: true });
			await rename(partial, join(directory, markerFile));
			await syncDirectory(directory);
		}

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
			/** Null only in recovery, when the key file is missing. */
			secrets: key && createSecrets(key, id),
			use,
			transaction: <T>(
				work: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>,
			) => use((connection) => connection.transaction(work, { behavior: "immediate" })),
			async replaceKey() {
				return createSecrets(await createKey(directory, keyPath), id);
			},
			close() {
				closing ??= use(async () => {
					await opened.close();
					lock.close();
				});
				return closing;
			},
		};
	} catch (error) {
		await client?.close().catch(() => {});
		lock.close();
		throw error;
	}
}

type Mode = "studio" | "recovery";
export type Opened = Awaited<ReturnType<typeof openDirectory>>;
export type Storage = Opened & { secrets: Secrets };
export type Connection = Parameters<Parameters<Opened["use"]>[0]>[0];
export type Transaction = Parameters<Parameters<Opened["transaction"]>[0]>[0];
