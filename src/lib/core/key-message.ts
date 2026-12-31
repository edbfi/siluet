import type { KeyAlgorithm } from "./key-algorithms";

/**
 * The message a browser key signs for one owner request. Browser and server build it the same way, so
 * a signature only proves the request it was made for.
 */
const keyPurposes = [
	"claim",
	"sign-in",
	/** Give the password again with the key of a session that goes on. */
	"reopen",
	"factor",
	/** Give the recovery key in place of a forgotten password, then a code, then a new password. */
	"recover",
	"recover-code",
	"recover-password",
	"resume",
	"sign-out",
] as const;
export type KeyPurpose = (typeof keyPurposes)[number];

export const isKeyPurpose = (value: unknown): value is KeyPurpose =>
	typeof value === "string" && (keyPurposes as readonly string[]).includes(value);

export type KeyMessage = {
	/** How the key signs, so that a signature never counts for another algorithm. */
	algorithm: KeyAlgorithm;
	purpose: KeyPurpose;
	/** The canonical origin, such as `http://127.0.0.1:3000`. */
	origin: string;
	installation: string;
	/**
	 * Empty for claim, sign-in, reopen and recover; the pending proof's digest, the SPKI or the login ID
	 * otherwise.
	 */
	binding: string;
	nonce: string;
};

export function keyMessage(message: KeyMessage) {
	const { algorithm, purpose, origin, installation, binding, nonce } = message;
	return new TextEncoder().encode(
		["siluet-browser-key/1", algorithm, purpose, origin, installation, binding, nonce].join("\n"),
	);
}

/** What a sign-in's base key signs, so its signature names only the candidate that replaces it. */
export const replacesBinding = (candidate: string) => `replaces:${candidate}`;

/** The next step of a recovery. */
export type RecoveryNext = { proof: string; next: "code" | "password"; username: string };

/** A session as the browser receives it. */
export type Issued = {
	bearer: string;
	sessionId: string;
	loginId: string;
	username: string;
	/** The session of the replaced key goes on, so that key stays and the new one is not needed. */
	kept?: boolean;
};

/**
 * Why the studio does not answer a session now, with status 423. Nothing was done.
 *
 * - `locked`: this browser has to give the password first.
 * - `finishing`: so does every browser. Siluet finishes jobs meanwhile, and then locks.
 * - `locking`: Siluet is about to lock, and answers again after that.
 * - `recovery-key`: the owner has to save the recovery key first.
 */
export type ClosedReason = "locked" | "finishing" | "locking" | "recovery-key";

/** Why a claim, sign-in, code or sign-out was refused. The browser branches on it, never on the message. */
export type RefusalReason =
	| "invalid-signature"
	| "invalid-claim"
	| "invalid-login"
	| "stale-proof"
	| "invalid-code"
	| "session-live"
	| "other-key"
	| ClosedReason;

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Unpadded base64url. */
export function toBase64Url(bytes: Uint8Array) {
	let text = "";
	for (let i = 0; i < bytes.length; i += 3) {
		const [a, b = 0, c = 0] = [bytes[i], bytes[i + 1], bytes[i + 2]];
		const word = (a << 16) | (b << 8) | c;
		text += alphabet[word >> 18] + alphabet[(word >> 12) & 63];
		if (i + 1 < bytes.length) text += alphabet[(word >> 6) & 63];
		if (i + 2 < bytes.length) text += alphabet[word & 63];
	}
	return text;
}

/** Strict unpadded base64url: any other spelling of the same bytes is refused. */
export function fromBase64Url(text: unknown): Uint8Array<ArrayBuffer> | null {
	if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1)
		return null;
	const bytes = new Uint8Array(Math.floor((text.length * 3) / 4));
	let word = 0;
	let bits = 0;
	let index = 0;
	for (const char of text) {
		word = (word << 6) | alphabet.indexOf(char);
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			bytes[index++] = (word >> bits) & 255;
		}
	}
	// Leftover bits must be zero, so each byte string has exactly one encoding.
	if (word & ((1 << bits) - 1)) return null;
	return bytes;
}
