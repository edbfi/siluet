import { type KeyAlgorithm, keyAlgorithms } from "../core/key-algorithms";
import { type KeyMessage, keyMessage, toBase64Url } from "../core/key-message";

/**
 * The browser key: one non-extractable key per installation in IndexedDB `siluet-owner`,
 * ML-DSA-87 where the browser had it when the key was made, and P-256 elsewhere. IndexedDB belongs
 * to the exact origin, so another port or address family never sees it. Each claim and sign-in on
 * `/setup` and `/sign-in` makes a candidate that replaces the stored key only once its session is
 * issued.
 */
export type BrowserKey = { key: CryptoKey; spki: string };
/**
 * A stored key that cannot sign in this browser. Without an SPKI, nothing of it can be read. It is a
 * `guess` if the browser did not say that it cannot use the key.
 */
export type UnusableKey = { key: null; spki: string | null; guess?: true };
/**
 * What a read of the store found. `null` is a browser without a key, and one with an unusable key
 * needs a new one as well. "unreadable" says nothing about the key: the read failed, and a later one
 * may work.
 */
export type StoredKey = BrowserKey | UnusableKey | null | "unreadable";
export const keyUnreadable =
	"This browser could not read its sign-in key. Try again, or check that it allows site data for this address.";

const database = "siluet-owner";
const store = "keys";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isInstallationId = (value: unknown): value is string =>
	typeof value === "string" && uuid.test(value);

function open() {
	return new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(database, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(store);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
		request.onblocked = () => reject(new Error("Key storage is blocked."));
	});
}
const valid = (value: unknown): value is BrowserKey =>
	typeof value === "object" &&
	value !== null &&
	(value as BrowserKey).key instanceof CryptoKey &&
	typeof (value as BrowserKey).spki === "string";

export function algorithmOf({ key }: BrowserKey): KeyAlgorithm {
	const { algorithm } = key;
	if (algorithm.name === "ML-DSA-87") return "ML-DSA-87";
	if (algorithm.name === "ECDSA" && "namedCurve" in algorithm && algorithm.namedCurve === "P-256")
		return "P-256";
	throw new DOMException("Unsupported sign-in key.", "NotSupportedError");
}

export async function signWith(record: BrowserKey, message: Omit<KeyMessage, "algorithm">) {
	const algorithm = algorithmOf(record);
	const signature = await crypto.subtle.sign(
		keyAlgorithms[algorithm].sign,
		record.key,
		keyMessage({ algorithm, ...message }),
	);
	return toBase64Url(new Uint8Array(signature));
}

/** The most specific product token in a user agent, such as `Chrome/159.0` or `Firefox/159.0`. */
export function browserName(userAgent: string) {
	for (const product of ["Edg", "OPR", "Firefox", "Chrome", "Version"]) {
		const token = userAgent.match(new RegExp(`\\b${product}/[\\d.]+`))?.[0];
		if (token) return product === "Version" ? `Safari/${token.slice(8)}` : token;
	}
	return userAgent.split(" ").at(-1) ?? "unknown browser";
}

/** Why this browser cannot keep a key here, naming the address and browser. */
export class KeyUnavailable extends Error {
	constructor() {
		super(
			`This browser cannot keep a sign-in key for ${location.origin}. Open Siluet at this address in a current browser with site data allowed (${browserName(navigator.userAgent)}).`,
		);
	}
}

/** Rejects unless this key can sign, with a signature that the server takes. */
async function signs(installation: string, record: BrowserKey) {
	const signature = await signWith(record, {
		purpose: "resume",
		origin: location.origin,
		installation,
		binding: record.spki,
		nonce: "capability-check",
	});
	const { keyLength, signatureLength } = keyAlgorithms[algorithmOf(record)];
	if (record.spki.length !== keyLength || signature.length !== signatureLength)
		throw new TypeError("The key or its signature has another length.");
}

/** One transaction on the stored keys. Settles only once it completes; a failure rejects. */
async function transact(mode: IDBTransactionMode, work: (keys: IDBObjectStore) => void) {
	const db = await open();
	try {
		await new Promise<void>((resolve, reject) => {
			const transaction = db.transaction(store, mode);
			work(transaction.objectStore(store));
			transaction.oncomplete = () => resolve();
			transaction.onerror = () => reject(transaction.error);
			transaction.onabort = () => reject(transaction.error);
		});
	} finally {
		db.close();
	}
}
/**
 * Load a record: undefined if there is none, and null if this browser cannot make a key of it, for
 * example after going back a version. Any other failure ends the transaction.
 */
function load(
	keys: IDBObjectStore,
	name: string,
	found: (record: BrowserKey | null | undefined) => void,
) {
	const read = keys.get(name);
	read.onsuccess = () => {
		const { result } = read;
		found(result === undefined ? undefined : valid(result) ? result : null);
	};
	read.onerror = (event) => {
		if (read.error?.name !== "DataCloneError") return;
		event.preventDefault();
		event.stopPropagation();
		found(null);
	};
}

/** The stored key, read-only. Never creates one, and never rejects. */
export async function readKey(installation: string): Promise<StoredKey> {
	if (!isInstallationId(installation)) return null;
	let record: BrowserKey | null | undefined;
	try {
		// Where site data is blocked, naming `indexedDB` can already throw.
		if (typeof indexedDB === "undefined") return null;
		await transact("readonly", (keys) =>
			load(keys, installation, (found) => {
				record = found;
			}),
		);
	} catch {
		return "unreadable";
	}
	if (record === undefined) return null;
	if (!record) return { key: null, spki: null };
	const stored: BrowserKey = record;
	for (let tries = 0; tries < 2; tries++)
		try {
			await signs(installation, stored);
			return stored;
		} catch (error) {
			// Any other failure can pass, so it gets a second try.
			const { name } = error as Error;
			if (name === "NotSupportedError" || name === "InvalidAccessError")
				return { key: null, spki: stored.spki };
		}
	return { key: null, spki: stored.spki, guess: true };
}

/**
 * A new key, once this browser has stored it and signed with what it stored. `KeyUnavailable` says that
 * the storage failed, and any other error that the browser cannot do this algorithm.
 */
async function makeKey(installation: string, algorithm: KeyAlgorithm): Promise<BrowserKey> {
	const pair = (await crypto.subtle.generateKey(keyAlgorithms[algorithm].key, false, [
		"sign",
		"verify",
	])) as CryptoKeyPair;
	const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
	const made: BrowserKey = { key: pair.privateKey, spki };
	let stored: BrowserKey | null | undefined;
	await transact("readwrite", (keys) => {
		// Deleted in the same transaction, so no other tab sees it and nothing stays behind.
		keys.put(made, "check");
		load(keys, "check", (found) => {
			stored = found;
		});
		keys.delete("check");
	}).catch((error: unknown) => {
		throw error instanceof DOMException && error.name === "DataCloneError"
			? error
			: new KeyUnavailable();
	});
	if (!stored) throw new TypeError("The key was not stored.");
	await signs(installation, stored);
	return made;
}

/** A new candidate key, held only in this tab's memory until its commit. */
export async function createCandidate(installation: string): Promise<BrowserKey> {
	if (!isInstallationId(installation) || !isSecureContext || !globalThis.crypto?.subtle)
		throw new KeyUnavailable();
	try {
		return await makeKey(installation, "ML-DSA-87").catch((error: unknown) => {
			// Storage that fails now may work later, so it is no reason for a weaker key.
			if (error instanceof KeyUnavailable) throw error;
			// A browser with partial ML-DSA support must still let the owner sign in.
			return makeKey(installation, "P-256");
		});
	} catch {
		throw new KeyUnavailable();
	}
}

/**
 * Store `candidate` in one readwrite transaction while the stored SPKI is still `expected`,
 * overwriting an unchanged record that cannot sign. False when another tab stored a key
 * first. Settles only once the transaction completes; a failing write rejects.
 */
export async function commitKey(
	installation: string,
	candidate: BrowserKey,
	expected: string | null,
) {
	let committed = false;
	await transact("readwrite", (keys) => {
		load(keys, installation, (record) => {
			const stored = record?.spki ?? null;
			if (stored === candidate.spki) committed = true;
			else if (stored === expected) {
				keys.put(candidate, installation);
				committed = true;
			}
		});
	});
	if (committed) void navigator.storage?.persist?.().catch(() => {});
	return committed;
}

/** Delete the key of a login that has ended, unless another tab has stored one since. */
export const forgetKey = (installation: string, spki: string) =>
	transact("readwrite", (keys) => {
		load(keys, installation, (record) => {
			if (record?.spki === spki) keys.delete(installation);
		});
	});
