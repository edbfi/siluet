import { type KeyAlgorithm, keyAlgorithms } from "../../core/key-algorithms";
import { fromBase64Url, type KeyMessage, keyMessage } from "../../core/key-message";

/** The bytes of a base64url text that has exactly this length. */
const read = (text: unknown, length: number) =>
	typeof text === "string" && text.length === length ? fromBase64Url(text) : null;

/**
 * Import a browser key sent as base64url SPKI. Only a key of this algorithm whose SPKI re-encodes to
 * exactly the bytes sent is accepted, so one key has one spelling in storage.
 */
export async function importBrowserKey(algorithm: KeyAlgorithm, spki: unknown) {
	const { key: kind, keyLength } = keyAlgorithms[algorithm];
	const der = read(spki, keyLength);
	if (!der) return null;
	try {
		const key = await crypto.subtle.importKey("spki", der, kind, true, ["verify"]);
		const canonical = new Uint8Array(await crypto.subtle.exportKey("spki", key));
		if (canonical.length !== der.length || canonical.some((byte, i) => byte !== der[i]))
			return null;
		return key;
	} catch {
		return null;
	}
}

/** Verify a signature over the request's message, by a key of the algorithm that the message names. */
export async function verifyKeySignature(spki: unknown, signature: unknown, message: KeyMessage) {
	const { sign, signatureLength } = keyAlgorithms[message.algorithm];
	const bytes = read(signature, signatureLength);
	const key = bytes && (await importBrowserKey(message.algorithm, spki));
	if (!key) return false;
	try {
		return await crypto.subtle.verify(sign, key, bytes, keyMessage(message));
	} catch {
		return false;
	}
}
