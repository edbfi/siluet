import { chmod, lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { requireSupportedPlatform } from "../platform";
import { initializeSchema } from "./installation-schema";

import { DirectoryPolicyError, preparePrivateDirectory } from "./private-directory";
import { acquireRecoveryLock, lockFilename } from "./recovery-lock";
import { verifyInstallationSchema, verifyRecoverySchema } from "./recovery-schema";

const storageError = () =>
	new Error(
		"Studio storage could not be verified. Check the installation directory. If initialization was interrupted, restore the installation backup or choose a new empty directory for a fresh setup.",
	);

const oldSchemaMessage =
	"This installation uses the old development schema. Keep its directory as a backup and choose a new empty directory to recreate the studio.";

export async function openInstallation(
	directory: string,
	mode: "startup" | "recovery" = "startup",
) {
	const recovery = mode === "recovery";
	let lock: Awaited<ReturnType<typeof acquireRecoveryLock>> | undefined;
	let client: Awaited<ReturnType<typeof connect>> | undefined;
	requireSupportedPlatform();
	try {
		directory = await preparePrivateDirectory(directory, recovery);
		const marker = join(directory, "installation.id");
		const database = join(directory, "studio.db");
		// Old installations have a bare UUID in installation.id. This check uses only
		// metadata: even a read-only database open can touch access times or WAL files.
		const existingMarker = await lstat(marker).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
			return null;
		});
		if (existingMarker?.isFile() && existingMarker.size === 36) {
			const file = await lstat(database);
			if (file.isFile() && file.size > 0) throw new DirectoryPolicyError(oldSchemaMessage);
			throw storageError();
		}
		const contents = await readdir(directory);
		if (
			!recovery &&
			contents.some((name) => name !== lockFilename && name !== `${lockFilename}-journal`) &&
			!contents.includes("installation.id")
		)
			throw storageError();
		lock = await acquireRecoveryLock(directory, recovery);
		const fresh = !recovery && (await readdir(directory)).every((name) => name === lockFilename);
		if (fresh) await writeFile(marker, `v1\n${crypto.randomUUID()}`, { flag: "wx", mode: 0o600 });
		if (!(await lstat(marker)).isFile() || (!fresh && !(await lstat(database)).isFile()))
			throw storageError();
		const text = await readFile(marker, "utf8");
		if (text.length !== 39 || !text.startsWith("v1\n")) throw storageError();
		const id = text.slice(3);
		if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
			throw storageError();
		// The embedded Turso driver waits for a competing writer for at most 500 ms.
		client = await connect(database, { fileMustExist: !fresh, timeout: 500 });
		const db = drizzle({ client });
		if (fresh) await initializeSchema(db, id);
		else if (recovery) await verifyRecoverySchema(db);
		else await verifyInstallationSchema(db);
		async function hasOwner() {
			const row = await db.get<{ installation_id: string; claimed: number; owners: number }>(
				sql`SELECT installation_id, claimed, (SELECT count(*) FROM owner) AS owners FROM installation WHERE singleton=1`,
			);
			if (
				!row ||
				row.installation_id !== id ||
				(row.claimed !== 0 && row.claimed !== 1) ||
				row.owners !== row.claimed
			)
				throw storageError();
			return row.claimed === 1;
		}
		if (!(await hasOwner()) && recovery) throw storageError();
		// Older versions created the database under the shell's umask. The entry points now
		// set 0077; tighten files that already exist.
		for (const name of ["studio.db", "studio.db-wal", "studio.db-shm"]) {
			const file = await lstat(join(directory, name)).catch(() => null);
			if (file?.isFile() && file.mode & 0o077) await chmod(join(directory, name), 0o600);
		}
		const opened = client;
		// Keep work on this connection outside any other caller's open transaction.
		let tail = Promise.resolve();
		function use<T>(work: (connection: typeof db) => Promise<T>) {
			const result = tail.then(() => work(db));
			tail = result.then(
				() => {},
				() => {},
			);
			return result;
		}
		return {
			id,
			directory,
			mode,
			use,
			hasOwner: () => use(hasOwner),
			close: () =>
				use(async () => {
					await opened.close();
					lock?.close();
				}),
		};
	} catch (error) {
		await client?.close().catch(() => {});
		lock?.close();
		// Turso holds an exclusive process lock on studio.db while a runtime has it open.
		// https://github.com/tursodatabase/turso/blob/v0.8.3/core/io/unix.rs
		if (
			error instanceof Error &&
			/Locking error: Failed locking file|locked by another process/i.test(error.message)
		)
			throw new DirectoryPolicyError("Studio installation is in use.");
		if (error instanceof DirectoryPolicyError) throw error;
		throw storageError();
	}
}
export type Installation = Awaited<ReturnType<typeof openInstallation>> & {
	/** Committed owner changes report the session digests they removed. */
	retireSessions?: (digests: ReadonlySet<string>) => void;
};
export type StudioDatabase = Parameters<Parameters<Installation["use"]>[0]>[0];
export type InstallationTransaction = Parameters<Parameters<StudioDatabase["transaction"]>[0]>[0];
export type OwnerTransaction = InstallationTransaction;
