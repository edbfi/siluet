import { expect, test } from "bun:test";
import { priceNeeds, priceText } from "./price-text";

test("words a price for one and for several jobs", () => {
	const credits = { known: true, amount: 0.1, currency: "credits", basis: "maximum" } as const;
	expect(priceText(credits, 3)).toBe("Up to 0.1 credits each, up to 0.3 credits in total");
	expect(priceText({ ...credits, amount: 1, basis: "exact" }, 1)).toBe("1 credit");
	expect(priceText({ known: true, amount: 0.0125, currency: "USD", basis: "list" }, 1)).toBe(
		"About $0.0125 at list price",
	);
	expect(priceText({ known: true, amount: 0.2, currency: "USD", basis: "list" }, 2)).toBe(
		"About $0.20 each, about $0.40 in total at list price",
	);
	expect(priceText({ ...credits, amount: 0 }, 1)).toBe("No extra charge");
	expect(priceText({ known: false, text: "2 per second" }, 1)).toBe("Price unknown");
	expect(priceText(undefined, 1)).toBe("Price unknown");
	expect(priceNeeds(["Duration"])).toBe("Set Duration to see the price");
	expect(priceNeeds(["Size", "Duration", "Sound"])).toBe(
		"Set Size, Duration and Sound to see the price",
	);
});
