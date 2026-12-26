import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createSecrets } from "./secrets";

const key = randomBytes(32);
const secrets = createSecrets(key, "studio");

test("a sealed value opens only for its own purpose, context, studio and key", () => {
	const link = "https://files.example.com/a.png?signature=1";
	const sealed = secrets.seal("result-link", ["job", 0], link);
	expect(sealed).not.toContain("example");
	expect(secrets.seal("result-link", ["job", 0], link)).not.toBe(sealed);
	expect(secrets.open("result-link", ["job", 0], sealed)).toBe(link);
	expect(secrets.open("result-link", ["job", 1], sealed)).toBeNull();
	expect(secrets.open("provider-key", ["job", 0], sealed)).toBeNull();
	expect(createSecrets(key, "other").open("result-link", ["job", 0], sealed)).toBeNull();
	expect(
		createSecrets(randomBytes(32), "studio").open("result-link", ["job", 0], sealed),
	).toBeNull();
});

test("damaged or cut off values do not open", () => {
	const bytes = Buffer.from(secrets.seal("provider-key", ["a"], "secret"), "base64");
	for (let at = 0; at < bytes.length; at++) {
		const damaged = Buffer.from(bytes);
		damaged[at] ^= 1;
		expect(secrets.open("provider-key", ["a"], damaged.toString("base64"))).toBeNull();
	}
	for (const size of [0, 11, 27, bytes.length - 1])
		expect(
			secrets.open("provider-key", ["a"], bytes.subarray(0, size).toString("base64")),
		).toBeNull();
});
