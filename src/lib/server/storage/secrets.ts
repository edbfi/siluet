import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, open, rename, rm, writeFile } from "node:fs/promises";
import { syncDirectory } from "./directory-sync";
import { DirectoryError } from "./private-directory";

const algorithm = "aes-256-gcm";
const keyBytes = 32;
const nonceBytes = 12;
const tagBytes = 16;

/** The data directory's key, or null when it has none. An empty file never held one. */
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
		if (!info.size) return null;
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
			// An empty file is in the way, or the filesystem has no links.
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

/** What a sealed value is for. Each purpose has its own derived key. */
type Purpose =
	| "authenticator"
	| "provider-key"
	| "result-link"
	| "upload-link"
	| "enhancer"
	| "request"
	| "message";

/**
 * Encrypts small values for storage. `context` names what a value belongs to, and a value moved
 * elsewhere does not open.
 */
export function createSecrets(key: Buffer, installation: string) {
	const keyFor = (purpose: Purpose) =>
		Buffer.from(hkdfSync("sha256", key, installation, purpose, keyBytes));
	const bind = (context: readonly unknown[]) => Buffer.from(JSON.stringify(context));
	return {
		seal(purpose: Purpose, context: readonly unknown[], value: string) {
			const nonce = randomBytes(nonceBytes);
			const cipher = createCipheriv(algorithm, keyFor(purpose), nonce);
			cipher.setAAD(bind(context));
			const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
			return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString("base64");
		},
		/** The value, or null when it was sealed for something else or is damaged. */
		open(purpose: Purpose, context: readonly unknown[], sealed: string) {
			const bytes = Buffer.from(sealed, "base64");
			if (bytes.length < nonceBytes + tagBytes) return null;
			const decipher = createDecipheriv(algorithm, keyFor(purpose), bytes.subarray(0, nonceBytes), {
				authTagLength: tagBytes,
			});
			decipher.setAAD(bind(context));
			decipher.setAuthTag(bytes.subarray(-tagBytes));
			try {
				return Buffer.concat([
					decipher.update(bytes.subarray(nonceBytes, -tagBytes)),
					decipher.final(),
				]).toString("utf8");
			} catch {
				return null;
			}
		},
	};
}
export type Secrets = ReturnType<typeof createSecrets>;
