import { createHash, randomBytes } from "node:crypto";
import { commonPasswords } from "./common-passwords";
import { AccessError } from "./errors";

export const randomToken = () => randomBytes(32).toString("base64url");
export const digestOf = (value: string) => createHash("sha256").update(value).digest("hex");

// The same text can reach Siluet in different bytes, depending on the keyboard and the system.
export const normalUsername = (name: string) => name.trim().normalize("NFC");
export const normalPassword = (password: string) => password.normalize("NFC");

/** Whether an owner can have this name. */
export function isUsername(name: string) {
	const text = normalUsername(name);
	return !!text && Array.from(text).length <= 64 && !/\p{Cc}/u.test(text);
}

const longestPattern = 8;
/** Whether the text is one pattern of a few characters, over and over. */
function repeats(text: string) {
	const characters = Array.from(text);
	for (let size = 1; size <= longestPattern; size++)
		if (characters.every((character, at) => at < size || character === characters[at - size]))
			return true;
	return false;
}

/** Refuse a password that is too short, too long or among the first that someone would guess. */
export function requireGoodPassword(password: string, username: string | null) {
	const text = normalPassword(password);
	if (Buffer.byteLength(text) > 1024 || Array.from(text).length < 15)
		throw new AccessError(
			"Use at least 15 characters and at most 1024 bytes for your password.",
			400,
		);
	const plain = text.toLowerCase();
	if (commonPasswords.has(plain) || repeats(plain))
		throw new AccessError("This password is easy to guess. Choose another one.", 400);
	const name = username && normalUsername(username).toLowerCase();
	if (name && !plain.replaceAll(name, "").trim())
		throw new AccessError("Your password must not be your username.", 400);
}
