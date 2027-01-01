/**
 * How a browser key can sign. `key` and `sign` are what WebCrypto takes. The lengths are those of the
 * SPKI and of a signature in unpadded base64url, and each is the only one.
 */
export const keyAlgorithms = {
	// FIPS 204, security category 5.
	"ML-DSA-87": {
		key: { name: "ML-DSA-87" },
		sign: { name: "ML-DSA-87" },
		keyLength: 3486,
		signatureLength: 6170,
	},
	// For browsers without ML-DSA.
	"P-256": {
		key: { name: "ECDSA", namedCurve: "P-256" },
		sign: { name: "ECDSA", hash: "SHA-256" },
		keyLength: 122,
		signatureLength: 86,
	},
} as const;
export type KeyAlgorithm = keyof typeof keyAlgorithms;

export const isKeyAlgorithm = (value: unknown): value is KeyAlgorithm =>
	typeof value === "string" && Object.hasOwn(keyAlgorithms, value);

/** A key as the server knows it. The algorithm that it was enrolled with is a part of it. */
export type PublicKey = { algorithm: KeyAlgorithm; spki: string };
