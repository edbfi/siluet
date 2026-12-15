import { expect, test } from "bun:test";
import { decimalOption } from "./decimal";

test("decimal edits distinguish omission, zero and equivalent JSON spellings", () => {
	expect(decimalOption("")).toBeUndefined();
	for (const text of [
		"0",
		"0.0",
		"-0.00",
		".125",
		"0.950",
		"01.5000",
		"1.20e-3",
		"5e-324",
		"0.0000001",
		"2.0",
	])
		expect(decimalOption(text)).toBe(Number(text));
});
test("partial, malformed and lossy decimals stay invalid until corrected", () => {
	for (const text of [
		"0.",
		".",
		" ",
		"1 2",
		"0x1",
		"1e",
		"NaN",
		"Infinity",
		"1e9999",
		"1e-9999",
		"0.999999999999999999",
		"1.00000000000000001",
		"4.9e-324",
		"0.1234567890123456789",
	])
		expect(decimalOption(text)).toBe(text);
});
