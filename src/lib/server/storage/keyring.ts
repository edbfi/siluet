import { createHash, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject, type Json } from "../../core/json";
import {
	type ArgonProfile,
	createPasswordSlot,
	createRecoverySlot,
	isPasswordSlot,
	isRecoverySlot,
	type Login,
	openPasswordSlot,
	openRecoverySlot,
	type PasswordSlot,
	type RecoverySlot,
	SlotError,
} from "../crypto/slot";
import { oneAtATime } from "../one-at-a-time";
import { syncDirectory } from "./directory-sync";
import { DirectoryError } from "./private-directory";

// The keyring holds the master key, wrapped once by the password and once by the recovery words.
// Without this file nothing in the data directory can be read again. Only the process that holds
// the directory's lock may use these functions.

export const keyringFile = "keyring";
/** Stands for every algorithm and size in the file. A change to any of them is a new number. */
const format = 1;
const sizeLimit = 8 * 1024;
const partialName = /^keyring\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export type Keyring = {
	format: typeof format;
	installation: string;
	/** Rises with every change. */
	revision: number;
	/** `recovery` is null until the owner has confirmed the words. */
	slots: { password: PasswordSlot; recovery: RecoverySlot | null };
};
export type OwnerSecret = Login | { words: string };

const checksum = (rest: object) => createHash("sha256").update(JSON.stringify(rest)).digest("hex");
const textOf = (rest: object, sum: string) =>
	`${JSON.stringify({ ...rest, checksum: sum }, null, "\t")}\n`;

const damaged = (path: string) =>
	new DirectoryError(`The keyring ${path} is damaged. Restore it from your backup.`);

function parse(text: string, path: string, installation: string): Keyring {
	let value: Json;
	try {
		value = JSON.parse(text);
	} catch {
		throw damaged(path);
	}
	if (!isObject(value)) throw damaged(path);
	// Every format ends in this checksum, so damage is never mistaken for another version.
	const { checksum: sum, ...rest } = value;
	if (sum !== checksum(rest) || text !== textOf(rest, sum)) throw damaged(path);
	if (rest.format !== format)
		throw new DirectoryError(
			`Another version of Siluet made the keyring ${path}. Use that version, and do not delete the file.`,
		);
	const { revision, slots } = rest;
	if (
		Object.keys(rest).join() !== "format,installation,revision,slots" ||
		typeof rest.installation !== "string" ||
		typeof revision !== "number" ||
		!Number.isSafeInteger(revision) ||
		revision < 1 ||
		!isObject(slots) ||
		Object.keys(slots).join() !== "password,recovery" ||
		!isPasswordSlot(slots.password) ||
		!(slots.recovery === null || isRecoverySlot(slots.recovery))
	)
		throw damaged(path);
	if (rest.installation !== installation)
		throw new DirectoryError(
			`The keyring ${path} belongs to another studio. Restore the whole directory from your backup.`,
		);
	const { password, recovery } = slots;
	return { format, installation, revision, slots: { password, recovery } };
}

async function load(path: string, installation: string) {
	// O_NONBLOCK: opening a pipe left at this path must not hang.
	const file = await open(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return null;
		throw new DirectoryError(`Siluet could not read the keyring ${path}.`);
	});
	if (!file) return null;
	try {
		const info = await file.stat();
		if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077)
			throw new DirectoryError(
				`The keyring must be private. Run chmod 600 ${path}, then try again.`,
			);
		if (info.size > sizeLimit) throw damaged(path);
		return parse(await file.readFile("utf8"), path, installation);
	} finally {
		await file.close();
	}
}

/** The master key. Whoever calls this overwrites it after use. */
export async function openKeyring(keyring: Keyring, secret: OwnerSecret, profile?: ArgonProfile) {
	const { password, recovery } = keyring.slots;
	try {
		if ("password" in secret) return await openPasswordSlot(password, keyring, secret, profile);
		if (!recovery) throw new SlotError("wrong");
		return openRecoverySlot(recovery, keyring, secret.words);
	} catch (error) {
		if (!(error instanceof SlotError) || error.reason !== "damaged") throw error;
		throw new DirectoryError(
			"The keyring is damaged. Restore the whole directory from your backup.",
		);
	}
}

// A read removes what a crash left behind, so it must not run while a write is under way.
const alone = oneAtATime();

/** The directory's keyring, or null when it has none. */
export const readKeyring = (directory: string, installation: string) =>
	alone(async () => {
		for (const name of await readdir(directory))
			if (partialName.test(name)) await rm(join(directory, name), { force: true });
		return load(join(directory, keyringFile), installation);
	});

/** Put `next` in the place of `seen`, once it is on the disk and `secret` opens it there. */
const replace = (
	directory: string,
	seen: Keyring | null,
	next: Keyring,
	master: Buffer,
	secret: OwnerSecret,
	profile?: ArgonProfile,
) =>
	alone(async () => {
		const path = join(directory, keyringFile);
		const partial = `${path}.${crypto.randomUUID()}`;
		try {
			try {
				await writeFile(partial, textOf(next, checksum(next)), {
					flag: "wx",
					mode: 0o600,
					flush: true,
				});
				const written = await load(partial, next.installation);
				const opened = written && (await openKeyring(written, secret, profile));
				const same = opened?.length === master.length && timingSafeEqual(opened, master);
				opened?.fill(0);
				if (!same) throw new Error("The new keyring holds another key.");
			} catch (cause) {
				throw new DirectoryError(
					`Siluet could not write the keyring ${path}, and left it as it was. Check the free space on the disk, then try again.`,
					{ cause },
				);
			}
			const current = await load(path, next.installation);
			if (JSON.stringify(current) !== JSON.stringify(seen))
				throw new DirectoryError(
					`The keyring ${path} has changed in the meantime. Restart Siluet, then try again.`,
				);
			await rename(partial, path);
		} finally {
			await rm(partial, { force: true });
		}
		await syncDirectory(directory);
		return next;
	});

// Each function below returns the keyring that is now in the directory. After an error other than a
// DirectoryError the new one may be in place already, so read it again.

/** Write the first keyring, for a new master key. */
export async function createKeyring(
	directory: string,
	installation: string,
	master: Buffer,
	login: Login,
	profile?: ArgonProfile,
) {
	const password = await createPasswordSlot(master, { format, installation }, login, profile);
	const next = { format, installation, revision: 1, slots: { password, recovery: null } } as const;
	return replace(directory, null, next, master, login, profile);
}

/** Give the keyring a new password. The recovery words stay as they are. */
export async function changePassword(
	directory: string,
	seen: Keyring,
	master: Buffer,
	login: Login,
	profile?: ArgonProfile,
) {
	const password = await createPasswordSlot(master, seen, login, profile);
	const next = { ...seen, revision: seen.revision + 1, slots: { ...seen.slots, password } };
	return replace(directory, seen, next, master, login, profile);
}

/** Give the keyring new recovery words, which the owner has confirmed. The old ones stop working. */
export async function changeRecoveryWords(
	directory: string,
	seen: Keyring,
	master: Buffer,
	words: string,
) {
	const recovery = createRecoverySlot(master, seen, words);
	const next = { ...seen, revision: seen.revision + 1, slots: { ...seen.slots, recovery } };
	return replace(directory, seen, next, master, { words });
}
