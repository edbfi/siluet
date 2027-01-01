import { describe, expect, test } from "bun:test";
import { type KeyAlgorithm, keyAlgorithms } from "../../core/key-algorithms";
import { fromBase64Url, type KeyMessage, keyMessage, toBase64Url } from "../../core/key-message";
import { importBrowserKey, verifyKeySignature } from "./browser-key";

// Authored for this test with WebCrypto: a P-256 public key and its signature over `message`.
const spki =
	"MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAET9H_5gjM_sETQrnWYfMB0k8rz8QBDnrG9OZiIKMSFlHrX5PP4tV8iLewc5ql1FjImgpSQfTBGmoTOw3oU0B0Mw";
const signature =
	"RG4w2NTL8tIVYRVK7xvCPtqlUuSKtvO8TwlPCeVWFeZrO_XukZ84ggD8jliyNMbZ0Xm0UcH8xEoUUqey3oipcQ";
const p384 =
	"MHYwEAYHKoZIzj0CAQYFK4EEACIDYgAE8JyAk5xj2wN_UpFAG4s66nz5onrlkNHNEp6m5GapgwdWu1702srxpHtQTe1klw3m_kE-YMtQsEAS0tRbp6Y-OjO2pWmEXdCXF5zoDvkjYxpC0HVtXIBIrimGVQ0kldZ_";
const message: KeyMessage = {
	algorithm: "P-256",
	purpose: "resume",
	origin: "http://127.0.0.1:3000",
	installation: "7d4f3f0e-2a1b-4c5d-8e9f-0a1b2c3d4e5f",
	binding: spki,
	nonce: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
};

describe("verifyKeySignature", () => {
	test("accepts the authored vector", async () => {
		expect(await verifyKeySignature(spki, signature, message)).toBe(true);
	});

	test("refuses each tampered field", async () => {
		for (const changed of [
			{ algorithm: "ML-DSA-87" as const },
			{ purpose: "sign-out" as const },
			{ origin: "http://127.0.0.1:3001" },
			{ origin: "http://[::1]:3000" },
			{ installation: "7d4f3f0e-2a1b-4c5d-8e9f-0a1b2c3d4e50" },
			{ binding: "" },
			{ nonce: "AQECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8" },
		])
			expect(await verifyKeySignature(spki, signature, { ...message, ...changed })).toBe(false);
		const flipped = fromBase64Url(signature) as Uint8Array;
		flipped[10] ^= 1;
		expect(await verifyKeySignature(spki, toBase64Url(flipped), message)).toBe(false);
	});

	test("takes only 64-byte P1363 signatures", async () => {
		const raw = fromBase64Url(signature) as Uint8Array;
		expect(await verifyKeySignature(spki, toBase64Url(raw.slice(0, 63)), message)).toBe(false);
		expect(await verifyKeySignature(spki, toBase64Url(Uint8Array.of(...raw, 0)), message)).toBe(
			false,
		);
		// The same signature in DER (SEQUENCE of two INTEGERs) is refused.
		const integer = (half: Uint8Array) => {
			let value = Array.from(half);
			while (value.length > 1 && value[0] === 0 && value[1] < 128) value = value.slice(1);
			if (value[0] >= 128) value = [0, ...value];
			return [2, value.length, ...value];
		};
		const body = [...integer(raw.slice(0, 32)), ...integer(raw.slice(32))];
		const der = Uint8Array.of(48, body.length, ...body);
		expect(await verifyKeySignature(spki, toBase64Url(der), message)).toBe(false);
	});

	test("takes only a canonical P-256 SPKI", async () => {
		expect(await importBrowserKey("P-256", spki)).not.toBeNull();
		expect(await importBrowserKey("P-256", p384)).toBeNull();
		expect(await verifyKeySignature(p384, signature, message)).toBe(false);
		const der = fromBase64Url(spki) as Uint8Array;
		expect(await importBrowserKey("P-256", toBase64Url(der.slice(0, 90)))).toBeNull();
		const broken = Uint8Array.from(der);
		broken[30] ^= 0xff; // a point off the curve
		expect(await importBrowserKey("P-256", toBase64Url(broken))).toBeNull();
		// The compressed encoding of the same point is a different spelling.
		const point = der.slice(26);
		const compressed = Uint8Array.of(
			...der.slice(0, 26),
			2 + (point[64] & 1),
			...point.slice(1, 33),
		);
		expect(await importBrowserKey("P-256", toBase64Url(compressed))).toBeNull();
		expect(await importBrowserKey("P-256", `${spki}=`)).toBeNull();
		expect(await importBrowserKey("P-256", undefined)).toBeNull();
	});

	const fresh = async (algorithm: KeyAlgorithm) => {
		const { key, sign } = keyAlgorithms[algorithm];
		const pair = (await crypto.subtle.generateKey(key, false, ["sign", "verify"])) as CryptoKeyPair;
		const der = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
		return {
			algorithm,
			der,
			spki: toBase64Url(der),
			sign: async (signed: KeyMessage) =>
				toBase64Url(
					new Uint8Array(await crypto.subtle.sign(sign, pair.privateKey, keyMessage(signed))),
				),
		};
	};

	test("a key and its signature count only for the algorithm that the message names", async () => {
		const [a, b] = await Promise.all([fresh("ML-DSA-87"), fresh("P-256")]);
		for (const [own, other] of [
			[a, b],
			[b, a],
		]) {
			const signed = { ...message, algorithm: own.algorithm };
			const signature = await own.sign(signed);
			expect(await verifyKeySignature(own.spki, signature, signed)).toBe(true);
			expect(await verifyKeySignature(other.spki, signature, signed)).toBe(false);
			// The same key signs a message that names the other algorithm.
			const renamed = { ...message, algorithm: other.algorithm };
			const crossed = await own.sign(renamed);
			for (const named of [signed, renamed])
				expect(await verifyKeySignature(own.spki, crossed, named)).toBe(false);
			expect(await importBrowserKey(other.algorithm, own.spki)).toBeNull();
		}
	});

	// Both ML-DSA-87 encodings end in A, Q, g or w. Set one unused bit in that character.
	const withTrailingBit = (text: string) =>
		text.slice(0, -1) + String.fromCharCode(text.charCodeAt(text.length - 1) + 1);

	test("takes only a canonical ML-DSA-87 SPKI", async () => {
		const { der, spki } = await fresh("ML-DSA-87");
		const takes = (bytes: Uint8Array) => importBrowserKey("ML-DSA-87", toBase64Url(bytes));
		expect(await importBrowserKey("ML-DSA-87", spki)).not.toBeNull();
		// The 22 bytes before the key say what it is, and have one spelling.
		for (let at = 0; at < 22; at++) {
			const changed = Uint8Array.from(der);
			changed[at] ^= 1;
			expect(await takes(changed)).toBeNull();
		}
		expect(await takes(der.slice(0, -1))).toBeNull();
		expect(await takes(Uint8Array.of(...der, 0))).toBeNull();
		expect(await importBrowserKey("ML-DSA-87", `${spki}=`)).toBeNull();
		expect(await importBrowserKey("ML-DSA-87", withTrailingBit(spki))).toBeNull();
	});

	test("takes only an intact, canonical 4627-byte ML-DSA-87 signature", async () => {
		const { algorithm, spki, sign } = await fresh("ML-DSA-87");
		const signed = { ...message, algorithm, binding: spki };
		const signature = await sign(signed);
		const verify = (text: string) => verifyKeySignature(spki, text, signed);
		const raw = fromBase64Url(signature) as Uint8Array;
		expect(raw).toHaveLength(4627);
		expect(await verify(signature)).toBe(true);
		expect(await verify(withTrailingBit(signature))).toBe(false);
		expect(await verify(toBase64Url(raw.slice(0, -1)))).toBe(false);
		expect(await verify(toBase64Url(Uint8Array.of(...raw, 0)))).toBe(false);
		raw[10] ^= 1;
		expect(await verify(toBase64Url(raw))).toBe(false);
	});
});
