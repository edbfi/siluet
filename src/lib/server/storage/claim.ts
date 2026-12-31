import { randomBytes } from "node:crypto";
import { lstat, mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ArgonProfile, Login } from "../crypto/slot";
import type { Directory } from "./directory";
import { syncDirectory } from "./directory-sync";
import { createKeyring, readKeyring } from "./keyring";
import { DirectoryError } from "./private-directory";
import { createDatabase, databaseFolder, type Transaction } from "./storage";

// A directory gets its owner in one step: writing the keyring. The database is complete before that,
// in a folder of its own, and is moved to its place after it. So a stop at any point leaves either no
// owner or a whole studio.

const claimFolder = "claim";

const exists = (path: string) =>
	lstat(path).then(
		() => true,
		(error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return false;
			throw error;
		},
	);

async function moveIntoPlace(path: string) {
	await rename(join(path, claimFolder), join(path, databaseFolder));
	await syncDirectory(path);
}

/** The keyring of the directory's owner, or null before there is one. Settles a claim that was stopped. */
export async function findKeyring({ id, path }: Pick<Directory, "id" | "path">) {
	const keyring = await readKeyring(path, id);
	const hasDatabase = await exists(join(path, databaseFolder));
	if (!keyring) {
		if (hasDatabase)
			throw new DirectoryError(
				`The keyring in ${path} is missing, and nothing opens without it. Restore the whole directory from your backup.`,
			);
		await rm(join(path, claimFolder), { recursive: true, force: true });
		return null;
	}
	if (!hasDatabase) {
		if (!(await exists(join(path, claimFolder))))
			throw new DirectoryError(
				`The database in ${path} is missing. Restore the whole directory from your backup.`,
			);
		await moveIntoPlace(path);
	}
	return keyring;
}

/** Give the directory its owner, with a new master key. `fill` writes the first rows. */
export async function claimDirectory<T>(
	{ id, path }: Pick<Directory, "id" | "path">,
	login: Login,
	fill: (tx: Transaction) => Promise<T>,
	profile?: ArgonProfile,
) {
	// An earlier claim may have got this far and failed afterwards.
	if (await readKeyring(path, id))
		throw new DirectoryError("This studio has an owner already. Restart Siluet, then sign in.");
	const folder = join(path, claimFolder);
	const master = randomBytes(32);
	try {
		await rm(folder, { recursive: true, force: true });
		await mkdir(folder, { mode: 0o700 });
		const filled = await createDatabase(folder, id, master, fill);
		await syncDirectory(folder);
		await syncDirectory(path);
		const keyring = await createKeyring(path, id, master, login, profile);
		await moveIntoPlace(path);
		return { keyring, master, filled };
	} catch (error) {
		master.fill(0);
		throw error;
	}
}
