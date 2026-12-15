import { expect, test } from "bun:test";
import { extensionTotals, validExtensionTotal } from "./seedance-extension";

test.each([
	["2", "1", 4],
	["3999", "1000", 4],
	["4", "1", 5],
	["4001", "1000", 5],
	["15", "1", 16],
	["17179869179", "4294967295", 4],
	["17179869181", "4294967295", 5],
] as const)("all and only whole totals above %s/%s", (numerator, denominator, minimum) => {
	const source = { numerator, denominator };
	const choices = Array.from({ length: 31 - minimum }, (_, i) => i + minimum);
	expect(extensionTotals(source)).toEqual({ choices, minimum, selected: minimum });
	for (let total = -1; total <= 31; total++)
		expect(validExtensionTotal(source, total)).toBe(choices.includes(total));
	for (const invalid of [undefined, null, "20", 15.5, NaN, Infinity, true])
		expect(validExtensionTotal(source, invalid)).toBe(false);
	expect(extensionTotals(source, 30)?.selected).toBe(30);
	expect(extensionTotals(source, minimum - 1)?.selected).toBeNull();
});
test("reject missing and invalid source measurements", () => {
	for (const source of [
		null,
		undefined,
		{ numerator: "1999", denominator: "1000" },
		{ numerator: "15001", denominator: "1000" },
		{ numerator: "2", denominator: "0" },
		{ numerator: "2.5", denominator: "1" },
	]) {
		expect(validExtensionTotal(source, 30)).toBe(false);
		expect(extensionTotals(source)).toBeNull();
	}
});
