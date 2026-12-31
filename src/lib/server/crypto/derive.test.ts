import { expect, test } from "bun:test";
import { deriveKey, deriveSlotKeys, hkdf } from "./derive";

const hex = (text: string) => Buffer.from(text, "hex");

test("HKDF gives the answer of RFC 5869, test case 1", () => {
	const key = hkdf(
		Buffer.alloc(22, 0x0b),
		hex("000102030405060708090a0b0c"),
		hex("f0f1f2f3f4f5f6f7f8f9"),
		42,
	);
	expect(key.toString("hex")).toBe(
		"3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
	);
});

test("each use, slot kind, studio and master key has its own key", () => {
	const master = Buffer.alloc(32, 1);
	const salt = Buffer.alloc(32, 2);
	const keys = [
		deriveKey(master, "a", "database"),
		deriveKey(master, "a", "files"),
		deriveKey(master, "b", "database"),
		deriveKey(salt, "a", "database"),
		deriveSlotKeys(master, salt, "password").subarray(0, 32),
		deriveSlotKeys(master, salt, "password").subarray(32),
		deriveSlotKeys(master, salt, "recovery").subarray(0, 32),
	].map((key) => key.toString("hex"));
	expect(new Set(keys).size).toBe(keys.length);
	expect(keys.every((key) => key.length === 64)).toBe(true);
});
