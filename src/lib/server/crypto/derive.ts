import { hkdfSync } from "node:crypto";

// Every label that a key is derived with. What a label stands for never changes, so that no key is
// ever used in two ways: a new use or a new algorithm gets a new label.

/** The keys that come from the master key. */
const masterLabels = {
	database: "siluet/v1/database",
	files: "siluet/v1/files",
	authenticator: "siluet/v1/sealed/authenticator",
	"provider-key": "siluet/v1/sealed/provider-key",
	"result-link": "siluet/v1/sealed/result-link",
	"upload-link": "siluet/v1/sealed/upload-link",
	enhancer: "siluet/v1/sealed/enhancer",
	request: "siluet/v1/sealed/request",
	message: "siluet/v1/sealed/message",
};
/** The keys that wrap the master key. They come from the owner's secrets. */
const slotLabels = {
	password: "siluet/v1/slot/password",
	recovery: "siluet/v1/slot/recovery",
};
export type KeyUse = keyof typeof masterLabels;
export type SlotKind = keyof typeof slotLabels;

/** HKDF-SHA-256 (RFC 5869). */
export const hkdf = (secret: Buffer, salt: string | Buffer, label: string | Buffer, size: number) =>
	Buffer.from(hkdfSync("sha256", secret, salt, label, size));

/** The 32-byte key for one use, which is different in every studio. */
export const deriveKey = (master: Buffer, installation: string, use: KeyUse) =>
	hkdf(master, installation, masterLabels[use], 32);

/** 64 bytes for one slot: its encryption key, then its commitment. */
export const deriveSlotKeys = (secret: Buffer, salt: Buffer, kind: SlotKind) =>
	hkdf(secret, salt, slotLabels[kind], 64);
