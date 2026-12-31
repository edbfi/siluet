import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, open, rename, rm, writeFile } from "node:fs/promises";
import { syncDirectory } from "./directory-sync";
import { DirectoryError } from "./private-directory";

export const keyFile = "studio.key";
const keyBytes = 32;

/** The data directory's key, or null when it has none. */
export async function readKey(path: string) {
	// O_NONBLOCK: opening a pipe left at this path must not hang.
	const file = await open(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return null;
		throw new DirectoryError(`Siluet could not read its key file ${path}.`);
	});
	if (!file) return null;
	try {
		const info = await file.stat();
		if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077)
			throw new DirectoryError(
				`The key file must be private. Run chmod 600 ${path}, then try again.`,
			);
		if (info.size !== keyBytes)
			throw new DirectoryError(`The key file ${path} is damaged. Restore it from your backup.`);
		return await file.readFile();
	} finally {
		await file.close();
	}
}

/** Give the directory a new key, whole or not at all, unless it has one by now. */
export async function createKey(directory: string, path: string) {
	const key = randomBytes(keyBytes);
	const partial = `${path}.${crypto.randomUUID()}`;
	try {
		await writeFile(partial, key, { flag: "wx", mode: 0o600, flush: true });
		// The owner may have just restored the key from a backup, and a link never replaces a file.
		const linked = await link(partial, path).then(
			() => true,
			() => false,
		);
		if (!linked) {
			// A key is there by now, or the filesystem has no links.
			const restored = await readKey(path);
			if (restored) return restored;
			await rename(partial, path);
		}
	} finally {
		await rm(partial, { force: true });
	}
	await syncDirectory(directory);
	return key;
}
