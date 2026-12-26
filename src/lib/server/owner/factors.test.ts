import { expect, test } from "bun:test";
import { checkStep, createRecoveryCodes, recoveryDigest } from "./factors";

const seed = Buffer.from("12345678901234567890");
test.each([
	[59, "287082"],
	[1111111109, "081804"],
	[1111111111, "050471"],
	[1234567890, "005924"],
	[2000000000, "279037"],
	[20000000000, "353130"],
] as const)("RFC 6238 SHA1 vector at %s reduced to six digits", (time, code) => {
	const step = Math.floor(time / 30);
	for (const offset of [-30000, 0, 30000])
		expect(checkStep(seed, code, time * 1000 + offset, -1)).toBe(step);
	expect(checkStep(seed, code, time * 1000, step)).toBeNull();
	expect(checkStep(seed, `${code} `, time * 1000, -1)).toBeNull();
});

test("a recovery code is read with or without dashes, for its own studio only", () => {
	const codes = createRecoveryCodes();
	expect(new Set(codes).size).toBe(10);
	const digest = recoveryDigest("studio", codes[0]);
	expect(recoveryDigest("studio", codes[0].toLowerCase().replaceAll("-", ""))).toBe(digest);
	expect(recoveryDigest("other", codes[0])).not.toBe(digest);
	expect(recoveryDigest("studio", codes[0].slice(1))).toBeNull();
});
