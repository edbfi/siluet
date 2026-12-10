// Test-only: a self-signed P-256 certificate for 127.0.0.1 and localhost, made at run time so no
// key material is ever committed. It is DER-encoded by hand; node:crypto only signs.
import { generateKeyPairSync, sign } from "node:crypto";

function length(size: number) {
	if (size < 0x80) return [size];
	const bytes: number[] = [];
	for (let rest = size; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
	return [0x80 | bytes.length, ...bytes];
}
const tlv = (tag: number, ...parts: Uint8Array[]) => {
	const body = Buffer.concat(parts);
	return Buffer.concat([Buffer.from([tag, ...length(body.length)]), body]);
};
const sequence = (...parts: Uint8Array[]) => tlv(0x30, ...parts);
function oid(text: string) {
	const [first, second, ...rest] = text.split(".").map(Number);
	const bytes = [first * 40 + second];
	for (const value of rest) {
		const chunk = [value & 0x7f];
		for (let v = value >> 7; v > 0; v >>= 7) chunk.unshift(0x80 | (v & 0x7f));
		bytes.push(...chunk);
	}
	return tlv(0x06, Buffer.from(bytes));
}
const name = (common: string) =>
	sequence(tlv(0x31, sequence(oid("2.5.4.3"), tlv(0x0c, Buffer.from(common)))));
const time = (tag: 0x17 | 0x18, text: string) => tlv(tag, Buffer.from(text));
const ecdsaSha256 = sequence(oid("1.2.840.10045.4.3.2"));

/** A fresh certificate and key, PEM-encoded for `Bun.listen` and a client's `ca`. */
export function loopbackCertificate({ expired = false } = {}) {
	const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const spki = publicKey.export({ type: "spki", format: "der" });
	const names = sequence(
		tlv(0x87, Buffer.from([127, 0, 0, 1])),
		tlv(0x82, Buffer.from("localhost")),
	);
	const tbs = sequence(
		tlv(0xa0, tlv(0x02, Buffer.from([2]))),
		tlv(0x02, Buffer.from([1])),
		ecdsaSha256,
		name("localhost"),
		expired
			? sequence(time(0x17, "200101000000Z"), time(0x17, "200102000000Z"))
			: sequence(time(0x17, "250101000000Z"), time(0x18, "20991231000000Z")),
		name("localhost"),
		spki,
		tlv(0xa3, sequence(sequence(oid("2.5.29.17"), tlv(0x04, names)))),
	);
	const signature = sign("sha256", tbs, privateKey);
	const der = sequence(tbs, ecdsaSha256, tlv(0x03, Buffer.from([0]), signature));
	const lines = der.toString("base64").match(/.{1,64}/g) ?? [];
	return {
		cert: `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`,
		key: String(privateKey.export({ type: "pkcs8", format: "pem" })),
	};
}
