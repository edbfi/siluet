import { randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { syncDirectory } from "./directory-sync";

export const providerKeyFilename = "provider-credentials.key";
const keySize = 32;

export class ProviderKeyPolicyError extends Error {
	constructor() {
		super("Provider key storage must be a private directory and a regular, unlinked key file.");
	}
}

export class TemporaryProviderKeyError extends ProviderKeyPolicyError {
	override message = "Provider key temporarily unavailable.";
}

export type KeyRead = "seedance-replacement";
const temporaryCodes = new Set(["EIO", "EINTR", "ENOMEM", "EMFILE", "ENFILE"]);

function code(error: unknown) {
	return error instanceof Error && "code" in error && typeof error.code === "string"
		? error.code
		: "";
}

function keyError(error: unknown, read?: KeyRead) {
	return read === "seedance-replacement" && temporaryCodes.has(code(error))
		? new TemporaryProviderKeyError()
		: new ProviderKeyPolicyError();
}

const isPrivate = (entry: Stats) => entry.uid === process.getuid?.() && (entry.mode & 0o077) === 0;

async function inspect(directory: string, path: string, read?: KeyRead) {
	try {
		const parent = await lstat(directory);
		if (!parent.isDirectory() || !isPrivate(parent)) throw new ProviderKeyPolicyError();
		const file = await lstat(path).catch((error: unknown) => {
			if (code(error) === "ENOENT") return null;
			throw error;
		});
		if (file && (!file.isFile() || file.nlink !== 1 || !isPrivate(file)))
			throw new ProviderKeyPolicyError();
		return { parent, file };
	} catch (error) {
		throw keyError(error, read);
	}
}

type KeyEntries = Awaited<ReturnType<typeof inspect>>;

function sameEntry(a: Stats, b: Stats) {
	return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.uid === b.uid;
}

function sameFile(a: Stats | null, b: Stats | null) {
	if (!a || !b) return a === b;
	return sameEntry(a, b) && a.nlink === b.nlink && a.size === b.size && a.ctimeMs === b.ctimeMs;
}

function sameEntries(a: KeyEntries, b: KeyEntries) {
	return sameEntry(a.parent, b.parent) && sameFile(a.file, b.file);
}

async function readOpenedKey(file: FileHandle, expected: Stats) {
	let key: Buffer | undefined;
	let failure: { error: unknown } | undefined;
	try {
		if (sameFile(expected, await file.stat())) key = await file.readFile();
	} catch (error) {
		failure = { error };
	}
	try {
		await file.close();
	} catch (error) {
		key?.fill(0);
		// A temporary close fault cannot mask a refused read or an unstable file.
		if (
			key?.length !== keySize &&
			!temporaryCodes.has(code(failure?.error)) &&
			temporaryCodes.has(code(error))
		)
			throw new ProviderKeyPolicyError();
		throw error;
	}
	if (failure) throw failure.error;
	if (key?.length === keySize) return key;
	key?.fill(0);
}

async function loadProviderKey(directory: string, path: string, read?: KeyRead) {
	for (let attempt = 0; attempt < 2; attempt++) {
		const inspected = await inspect(directory, path, read);
		if (!sameEntries(inspected, await inspect(directory, path, read))) continue;
		if (!inspected.file || inspected.file.size !== keySize) return { inspected, key: null };

		try {
			// O_NONBLOCK: a FIFO swapped in after the checks opens at once and fails them.
			const file = await open(
				path,
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
			const key = await readOpenedKey(file, inspected.file);
			if (key) return { inspected, key };
		} catch (error) {
			if (code(error) === "ENOENT") continue;
			throw keyError(error, read);
		}
	}
	throw new ProviderKeyPolicyError();
}

export async function readProviderKey(directory: string, read?: KeyRead) {
	return (await loadProviderKey(directory, join(directory, providerKeyFilename), read)).key;
}

async function writeTemporaryKey(path: string, key: Buffer) {
	const file = await open(path, "wx", 0o600);
	try {
		await file.writeFile(key);
		await file.sync();
	} finally {
		await file.close();
	}
}

// Inspect permissions and write a private candidate outside the database queue.
export async function prepareProviderKey(directory: string) {
	const path = join(directory, providerKeyFilename);
	const { inspected, key: current } = await loadProviderKey(directory, path);
	const key = current ?? randomBytes(keySize);
	let temporary: { path: string; file: Stats } | undefined;
	if (!current) {
		const temporaryPath = join(directory, `${providerKeyFilename}.${crypto.randomUUID()}.tmp`);
		try {
			await writeTemporaryKey(temporaryPath, key);
			const { file } = await inspect(directory, temporaryPath);
			if (file?.size !== keySize) throw new ProviderKeyPolicyError();
			temporary = { path: temporaryPath, file };
		} catch (error) {
			await rm(temporaryPath, { force: true });
			throw error;
		}
	}

	return {
		key,
		// Call inside an immediate database transaction. Another connection may
		// have published its own key since this one's permission check.
		async publishIfCurrent() {
			if (!sameEntries(inspected, await inspect(directory, path))) return false;
			if (temporary) {
				if (!sameFile(temporary.file, (await inspect(directory, temporary.path)).file))
					throw new ProviderKeyPolicyError();
				await rename(temporary.path, path);
				temporary = undefined;
				await syncDirectory(directory);
			}
			return true;
		},
		async discard() {
			if (temporary) await rm(temporary.path, { force: true });
		},
	};
}
