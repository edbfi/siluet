import { createHash } from "node:crypto";

export const sha256 = (content: string | Uint8Array) =>
	createHash("sha256").update(content).digest("hex");

/** Short enough to read in a corrections file. It detects edits, not attacks. */
export const fingerprint = (text: string) => sha256(text).slice(0, 16);
