import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const algorithm = "aes-256-gcm";
const keyBytes = 32;
const nonceBytes = 12;
const tagBytes = 16;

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
