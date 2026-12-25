import { expect, test } from "bun:test";
import type { Price } from "../../core/price";
import { contradicts } from "./price-check";

test.each<[Price["basis"], number, "credits" | "USD", boolean]>([
	["exact", 10, "credits", false],
	["exact", 10.05, "credits", false],
	["exact", 9, "credits", true],
	["exact", 12, "credits", true],
	["list", 12, "credits", true],
	["maximum", 2, "credits", false],
	["maximum", 12, "credits", true],
	["exact", 0.05, "USD", false],
])("an %s price of 10 credits, charged %p %s", (basis, amount, currency, expected) => {
	const estimate = { known: true, amount: 10, currency: "credits", basis } as const;
	expect(contradicts(estimate, { state: "settled", amount, currency })).toBe(expected);
});
