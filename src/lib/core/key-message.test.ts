import { expect, test } from "bun:test";
import { fromBase64Url, keyMessage, replacesBinding, toBase64Url } from "./key-message";

test("the signed message joins its fields with LF under the version line", () => {
	const fields = {
		algorithm: "P-256",
		purpose: "sign-in",
		origin: "http://127.0.0.1:3000",
		installation: "7d4f3f0e-2a1b-4c5d-8e9f-0a1b2c3d4e5f",
		nonce: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
	} as const;
	const text = (binding: string) =>
		new TextDecoder().decode(keyMessage({ ...fields, binding })).split("\n");
	const lines = ["siluet-browser-key/1", "P-256", "sign-in", fields.origin, fields.installation];
	expect(text("")).toEqual([...lines, "", fields.nonce]);
	expect(text(replacesBinding("candidate"))).toEqual([
		...lines,
		"replaces:candidate",
		fields.nonce,
	]);
});

test("base64url has one spelling per byte string", () => {
	const bytes = Uint8Array.from({ length: 33 }, (_, i) => i * 7);
	for (const length of [0, 1, 2, 3, 32, 33]) {
		const slice = bytes.slice(0, length);
		expect(fromBase64Url(toBase64Url(slice))).toEqual(slice);
	}
	expect(fromBase64Url("AB")).toBeNull(); // nonzero trailing bits
	expect(fromBase64Url("AA==")).toBeNull();
	expect(fromBase64Url("A")).toBeNull();
	expect(fromBase64Url("AA+/")).toBeNull();
	expect(fromBase64Url(7)).toBeNull();
});
