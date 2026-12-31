import { Database, SQLiteError } from "bun:sqlite";
import { constants } from "node:fs";
import { open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { syncDirectory } from "./directory-sync";
import { DirectoryError, preparePrivateDirectory } from "./private-directory";
import { schemaId } from "./schema";

export const markerFile = "installation.id";
export const lockFile = "studio.lock";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const markerText = (id: string) => `siluet ${schemaId} ${id}\n`;

export const unrecognized = (directory: string) =>
	new DirectoryError(
		`Siluet does not recognize the files in ${directory}. Another version of Siluet may have made them, so do not delete them. If one did, check out its commit to open them. To start a new studio, set SILUET_DATA_DIR to an empty directory.`,
	);
const inUse = () => new DirectoryError("Siluet is already running with this data directory.");

/**
 * Whether a first start left nothing but its lock and an unfinished marker. The marker comes before
 * everything else, so there is nothing to lose.
 */
const neverMarked = (names: string[]) =>
	names.every(
		(name) =>
			name === lockFile ||
			name === `${lockFile}-journal` ||
			(name.startsWith(`${markerFile}.`) && uuid.test(name.slice(markerFile.length + 1))),
	);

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
	if (neverMarked(names)) return null;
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
		if (!uuid.test(id) || text !== markerText(id)) throw unrecognized(directory);
		return id;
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

/**
 * Take the data directory for this process, until `release`. With `create`, one without a
 * marker becomes a studio's if nothing else is in it, and an absent one is made.
 */
export async function holdDirectory(path: string, { create }: { create: boolean }) {
	const directory = await preparePrivateDirectory(path, { create });
	let marked = await readMarker(directory);
	if (!marked && !create)
		throw new DirectoryError(`There is no Siluet studio in ${directory}. Check SILUET_DATA_DIR.`);

	const lock = acquireLock(directory);
	try {
		// Another first start may have written the marker just before this one took the lock.
		marked ??= await readMarker(directory);
		const id = marked ?? crypto.randomUUID();
		if (!marked) await writeMarker(directory, id);
		return { id, path: directory, release: () => lock.close() };
	} catch (error) {
		lock.close();
		throw error;
	}
}
export type Directory = Awaited<ReturnType<typeof holdDirectory>>;
