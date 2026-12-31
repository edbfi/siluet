import {
	argon2,
	createCipheriv,
	createDecipheriv,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";
import { entropyToMnemonic, mnemonicToEntropy } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { isObject, type Json } from "../../core/json";
import { oneAtATime } from "../one-at-a-time";
import { normalPassword, normalUsername } from "../owner/credentials";
import { deriveSlotKeys, type SlotKind } from "./derive";

const algorithm = "aes-256-gcm";
const keyBytes = 32;
const tagBytes = 16;
const saltBytes = 32;
const argonSaltBytes = 16;
// Each wrap has a new salt and so a new key, which encrypts nothing else. Its nonce can be fixed.
const nonce = Buffer.alloc(12);

/** How much work Argon2id does for a password. `memory` is in KiB. */
export type ArgonProfile = { memory: number; passes: number; lanes: number };
/** The only profile that this keyring format allows. */
export const ownerProfile: ArgonProfile = { memory: 256 * 1024, passes: 3, lanes: 4 };

type Wrapped = { salt: string; commitment: string; wrapped: string };
export type RecoverySlot = Wrapped;
export type PasswordSlot = { argon2id: ArgonProfile & { salt: string } } & Wrapped;
/** The keyring that a slot belongs to. The slot opens in no other. */
export type Place = { format: number; installation: string };
export type Login = { username: string; password: string };

export class SlotError extends Error {
	override name = "SlotError";
	/**
	 * - `mistyped`: these are not 24 words with a right checksum, so nothing was tried.
	 * - `wrong`: the secret does not open this slot.
	 * - `damaged`: the slot was changed, or belongs to another keyring.
	 */
	constructor(readonly reason: "mistyped" | "wrong" | "damaged") {
		super(`The master key could not be opened (${reason}).`);
	}
}

/** What the wrap authenticates: everything about a slot but the wrapped key itself. */
const bind = (
	{ format, installation }: Place,
	kind: SlotKind,
	argon: PasswordSlot["argon2id"] | null,
	{ salt, commitment }: Omit<Wrapped, "wrapped">,
) =>
	Buffer.from(
		JSON.stringify([
			format,
			installation,
			kind,
			argon && [argon.memory, argon.passes, argon.lanes, argon.salt],
			salt,
			commitment,
		]),
	);

function wrap(
	master: Buffer,
	place: Place,
	kind: SlotKind,
	secret: Buffer,
	argon: PasswordSlot["argon2id"] | null,
): Wrapped {
	const salt = randomBytes(saltBytes);
	const keys = deriveSlotKeys(secret, salt, kind);
	try {
		const head = {
			salt: salt.toString("base64"),
			commitment: keys.subarray(keyBytes).toString("base64"),
		};
		const cipher = createCipheriv(algorithm, keys.subarray(0, keyBytes), nonce);
		cipher.setAAD(bind(place, kind, argon, head));
		const wrapped = Buffer.concat([cipher.update(master), cipher.final(), cipher.getAuthTag()]);
		return { ...head, wrapped: wrapped.toString("base64") };
	} finally {
		keys.fill(0);
	}
}

function unwrap(
	slot: Wrapped,
	place: Place,
	kind: SlotKind,
	secret: Buffer,
	argon: PasswordSlot["argon2id"] | null,
) {
	const keys = deriveSlotKeys(secret, Buffer.from(slot.salt, "base64"), kind);
	try {
		// GCM alone can be made to open under two keys. The commitment allows only one.
		if (!timingSafeEqual(keys.subarray(keyBytes), Buffer.from(slot.commitment, "base64")))
			throw new SlotError("wrong");
		const bytes = Buffer.from(slot.wrapped, "base64");
		const decipher = createDecipheriv(algorithm, keys.subarray(0, keyBytes), nonce, {
			authTagLength: tagBytes,
		});
		decipher.setAAD(bind(place, kind, argon, slot));
		decipher.setAuthTag(bytes.subarray(-tagBytes));
		const master = decipher.update(bytes.subarray(0, -tagBytes));
		try {
			decipher.final();
		} catch {
			master.fill(0);
			throw new SlotError("damaged");
		}
		return master;
	} finally {
		keys.fill(0);
	}
}

// Each attempt takes the profile's whole memory.
const attempt = oneAtATime();

function stretch(
	{ username, password }: Login,
	{ memory, passes, lanes }: ArgonProfile,
	salt: Buffer,
) {
	return attempt(async () => {
		const message = Buffer.from(normalPassword(password));
		try {
			return await new Promise<Buffer>((resolve, reject) =>
				argon2(
					"argon2id",
					{
						message,
						nonce: salt,
						associatedData: Buffer.from(normalUsername(username)),
						memory,
						passes,
						parallelism: lanes,
						tagLength: keyBytes,
					},
					(error, key) => (error ? reject(error) : resolve(key)),
				),
			);
		} finally {
			message.fill(0);
		}
	});
}

/** Wrap the master key with a password. Tests give a cheaper profile. */
export async function createPasswordSlot(
	master: Buffer,
	place: Place,
	login: Login,
	{ memory, passes, lanes }: ArgonProfile = ownerProfile,
): Promise<PasswordSlot> {
	const salt = randomBytes(argonSaltBytes);
	const argon2id = { memory, passes, lanes, salt: salt.toString("base64") };
	const secret = await stretch(login, argon2id, salt);
	try {
		return { argon2id, ...wrap(master, place, "password", secret, argon2id) };
	} finally {
		secret.fill(0);
	}
}

/** The master key. Whoever calls this overwrites it after use. */
export async function openPasswordSlot(
	slot: PasswordSlot,
	place: Place,
	login: Login,
	profile: ArgonProfile = ownerProfile,
) {
	const { argon2id } = slot;
	// A file must not choose how much memory is taken, nor make guessing cheaper.
	if (
		argon2id.memory !== profile.memory ||
		argon2id.passes !== profile.passes ||
		argon2id.lanes !== profile.lanes
	)
		throw new SlotError("damaged");
	const secret = await stretch(login, profile, Buffer.from(argon2id.salt, "base64"));
	try {
		return unwrap(slot, place, "password", secret, argon2id);
	} finally {
		secret.fill(0);
	}
}

/** A new recovery key: 32 random bytes as 24 words. */
export function createRecoveryWords() {
	const secret = randomBytes(keyBytes);
	try {
		return entropyToMnemonic(secret, wordlist);
	} finally {
		secret.fill(0);
	}
}

/** The bytes behind the words, however they were copied: with numbers, capitals or line breaks. */
function readWords(text: string) {
	const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
	// Fewer words can have a right checksum too.
	if (words.length !== 24) throw new SlotError("mistyped");
	try {
		return Buffer.from(mnemonicToEntropy(words.join(" "), wordlist).buffer);
	} catch {
		// The library's own error may name the words.
		throw new SlotError("mistyped");
	}
}

/** Wrap the master key with recovery words. */
export function createRecoverySlot(master: Buffer, place: Place, words: string): RecoverySlot {
	const secret = readWords(words);
	try {
		return wrap(master, place, "recovery", secret, null);
	} finally {
		secret.fill(0);
	}
}

/** The master key. Whoever calls this overwrites it after use. */
export function openRecoverySlot(slot: RecoverySlot, place: Place, words: string) {
	const secret = readWords(words);
	try {
		return unwrap(slot, place, "recovery", secret, null);
	} finally {
		secret.fill(0);
	}
}

const hasFields = (value: Json, ...names: string[]) =>
	isObject(value) && Object.keys(value).join() === names.join();
const holds = (value: Json, bytes: number) =>
	typeof value === "string" &&
	Buffer.from(value, "base64").length === bytes &&
	Buffer.from(value, "base64").toString("base64") === value;
const isWrapped = (value: Json) =>
	isObject(value) &&
	holds(value.salt, saltBytes) &&
	holds(value.commitment, keyBytes) &&
	holds(value.wrapped, keyBytes + tagBytes);

/** Whether a value from a file has exactly the form of a slot. */
export const isRecoverySlot = (value: Json): value is RecoverySlot =>
	hasFields(value, "salt", "commitment", "wrapped") && isWrapped(value);
export function isPasswordSlot(value: Json): value is PasswordSlot {
	if (!isObject(value) || !hasFields(value, "argon2id", "salt", "commitment", "wrapped"))
		return false;
	const { argon2id } = value;
	return (
		isWrapped(value) &&
		isObject(argon2id) &&
		hasFields(argon2id, "memory", "passes", "lanes", "salt") &&
		[argon2id.memory, argon2id.passes, argon2id.lanes].every(Number.isSafeInteger) &&
		holds(argon2id.salt, argonSaltBytes)
	);
}
