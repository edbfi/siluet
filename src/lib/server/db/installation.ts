import { constants } from "node:fs";
import { chmod, lstat, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { requireSupportedPlatform } from "../platform";
import { initializeSchema } from "./installation-schema";

import { DirectoryPolicyError, preparePrivateDirectory } from "./private-directory";
import {
	acquireRecoveryLock,
	initializationInProgress,
	installationInUse as inUse,
	lockFilename,
} from "./recovery-lock";
import { verifyInstallationSchema, verifyRecoverySchema } from "./recovery-schema";
import { submitHolds } from "./submit-holds";

const storageError = () =>
	new Error(
		"Studio storage could not be verified. Check the installation directory. If initialization was interrupted, restore the installation backup or choose a new empty directory for a fresh setup.",
	);

const oldSchemaMessage =
	"This installation uses the old development schema. Keep its directory as a backup and choose a new empty directory to recreate the studio.";
const markerModeMessage =
	"The installation marker must be private. In the data directory, run chmod 600 installation.id, then try again.";
/** The canonical schema's marker version (D3). */
export const markerVersion = "v16";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const inspect = (path: string) =>
	lstat(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
		return null;
	});

async function markerText(path: string) {
	const info = await inspect(path);
	if (!info) return null;
	if (
		!info.isFile() ||
		info.uid !== process.getuid?.() ||
		info.nlink !== 1 ||
		(info.size !== 36 && info.size !== 39 && info.size !== 40)
	)
		throw storageError();
	if (info.mode & 0o077) throw new DirectoryPolicyError(markerModeMessage);
	const file = await open(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (constants.O_NOATIME ?? 0),
	);
	try {
		const stat = await file.stat();
		if (!stat.isFile() || stat.dev !== info.dev || stat.ino !== info.ino || stat.size !== info.size)
			throw storageError();
		const bytes = Buffer.alloc(40);
		const { bytesRead } = await file.read(bytes);
		if (bytesRead !== info.size) throw storageError();
		return bytes.toString("utf8", 0, bytesRead);
	} finally {
		await file.close();
	}
}

async function inspectLayout(directory: string, recovery: boolean) {
	const marker = await markerText(join(directory, "installation.id"));
	const file = await inspect(join(directory, "studio.db"));
	const database = file?.isFile() && file.size > 0;
	if (marker !== null) {
		const id = marker.slice(markerVersion.length + 1);
		if (
			database &&
			markerVersion.startsWith("v") &&
			(uuid.test(marker) ||
				(/^v(?:[1-9]|1[0-5])\n/.test(marker) && uuid.test(marker.slice(marker.indexOf("\n") + 1))))
		)
			throw new DirectoryPolicyError(oldSchemaMessage);
		if (!marker.startsWith(`${markerVersion}\n`) || !uuid.test(id)) throw storageError();
		if (database) return id;
	} else if (
		!recovery &&
		!file &&
		(await readdir(directory)).every(
			(name) => name === lockFilename || name === `${lockFilename}-journal`,
		)
	) {
		return null;
	}
	if (!recovery && (await initializationInProgress(directory))) throw inUse();
	throw storageError();
}

/** Publish the complete marker while the initializer still holds the exclusive lock. */
async function publishMarker(marker: string, id: string) {
	const temporary = `${marker}.${id}.tmp`;
	try {
		await writeFile(temporary, `${markerVersion}\n${id}`, { flag: "wx", mode: 0o600, flush: true });
		if (await inspect(marker)) throw storageError();
		await rename(temporary, marker);
	} finally {
		await rm(temporary, { force: true }).catch(() => {});
	}
}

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
		// Check the marker before opening either database, then recheck under the lock.
		const inspected = await inspectLayout(directory, recovery);
		const fresh = inspected === null;
		lock = await acquireRecoveryLock(directory, recovery, fresh);
		if ((await inspectLayout(directory, recovery)) !== inspected) throw inUse();
		const id = inspected ?? crypto.randomUUID();
		// The embedded Turso driver waits for a competing writer for at most 500 ms.
		client = await connect(database, { fileMustExist: !fresh, timeout: 500 });
		const db = drizzle({ client });
		if (fresh) {
			await initializeSchema(db, id);
			await publishMarker(marker, id);
			// Admit other readers of the recovery sentinel only after initialization.
			lock.exec("COMMIT; BEGIN");
			lock.query("SELECT version FROM recovery_lock").get();
		} else if (recovery) await verifyRecoverySchema(db);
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
		const holds = submitHolds(id, use, !recovery);
		return {
			recordSubmitCooldown: holds.record,
			id,
			directory,
			mode,
			use,
			hasOwner: () => use(hasOwner),
			async close() {
				await holds.close();
				await use(async () => {
					await opened.close();
					lock?.close();
				});
			},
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
			throw inUse();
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
