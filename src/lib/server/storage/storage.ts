import { Database, SQLiteError } from "bun:sqlite";
import { constants } from "node:fs";
import { lstat, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { requireSupportedPlatform } from "../platform";
import { syncDirectory } from "./directory-sync";
import { DirectoryError, preparePrivateDirectory } from "./private-directory";
import { sealPlainRequests } from "./request-files";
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
 * Whether a first start left nothing but its lock and an unfinished marker. The marker comes before
 * everything else, so there is nothing to lose. Siluet 0.1.0 could leave the marker itself empty.
 */
async function neverMarked(directory: string, names: string[]) {
	for (const name of names) {
		if (name === lockFile || name === `${lockFile}-journal`) continue;
		if (name.startsWith(`${markerFile}.`) && uuid.test(name.slice(markerFile.length + 1))) continue;
		if (name !== markerFile) return false;
		const info = await lstat(join(directory, name));
		if (!info.isFile() || info.size) return false;
	}
	return true;
}

/** Write the marker whole or not at all. */
async function writeMarker(directory: string, id: string) {
	const partial = join(directory, `${markerFile}.${crypto.randomUUID()}`);
	try {
		await writeFile(partial, markerText(id), { flag: "wx", mode: 0o600, flush: true });
		await rename(partial, join(directory, markerFile));
	} finally {
		await rm(partial, { force: true });
	}
	await syncDirectory(directory);
}

/**
 * The installation ID in the directory's marker, or null for a directory that never got one.
 * Anything else is refused. This only reads, and first runs before Siluet touches any file there.
 */
async function readMarker(directory: string) {
	const names = await readdir(directory);
	if (await neverMarked(directory, names)) return null;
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
	} catch (error) {
		lock.close();
		// Taking the lock writes a journal, which also fails on a full disk.
		throw error instanceof SQLiteError && error.code === "SQLITE_BUSY" ? inUse() : error;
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
	let marked = await readMarker(directory);
	if (!marked && recovery)
		throw new DirectoryError(`There is no Siluet studio in ${directory}. Check SILUET_DATA_DIR.`);

	const lock = acquireLock(directory);
	let client: Awaited<ReturnType<typeof connect>> | undefined;
	try {
		// Another first start may have written the marker just before this one took the lock.
		marked ??= await readMarker(directory);
		const id = marked?.id ?? crypto.randomUUID();
		if (!marked) await writeMarker(directory, id);

		const keyPath = join(directory, keyFile);
		const database = join(directory, databaseFile);
		let key = await readKey(keyPath);
		// The key file comes last, so a directory without one never finished being set up. Siluet 0.1.0
		// could leave it empty, but the database was there by then.
		const keyed = await exists(keyPath);
		const lost = () =>
			new DirectoryError(`${database} is missing. Restore the whole directory from a backup.`);
		if (keyed && !(await exists(database))) throw lost();
		client = await connect(database, { timeout: 500 });
		const db = drizzle({ client });
		const ready = await db.get(
			sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='installation'`,
		);
		if (!ready && keyed) throw lost();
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
				`${keyPath} is missing or empty. Restore it from your backup, or run bun run owner:recover to replace it and the secrets it protects.`,
			);

		if (marked?.upgrade)
			await db.transaction(async (tx) => {
				for (const statement of enhancerTables) await tx.run(sql.raw(statement));
			});
		/** The marker comes last, so a conversion that stopped runs again from its start. */
		const convert = async (secrets: Secrets) => {
			if (!marked?.upgrade) return;
			await sealPlainRequests(directory, secrets);
			await writeMarker(directory, id);
		};
		const secrets = key && createSecrets(key, id);
		// Recovery without a key converts once it has made a new one.
		if (secrets) await convert(secrets);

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
			/** Null only in recovery, when the key file was missing or empty. */
			secrets,
			use,
			transaction: <T>(
				work: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>,
			) => use((connection) => connection.transaction(work, { behavior: "immediate" })),
			/** Whether the key file holds a key now, which the owner may have put back since. */
			hasKey: async () => !!(await readKey(keyPath)),
			async replaceKey() {
				const secrets = createSecrets(await createKey(directory, keyPath), id);
				await convert(secrets);
				return secrets;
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
