import type { JsonObject } from "#lib/core/json.ts";
import type { Estimate, Price } from "#lib/core/price.ts";
import type { JsonSchema } from "#lib/core/schema.ts";

export type Estimator = (
	price: Price,
	request: {
		input: JsonObject;
		schema: JsonSchema;
		/** Length of each attached clip, by the text that stands for it in the input. */
		clipSeconds: Record<string, number>;
	},
) => Estimate;

export function amountText(amount: number, currency: Price["currency"]) {
	// Joined parts of a cent must not show as 0.30000000000000004.
	const value = Number(amount.toFixed(6));
	if (currency === "credits")
		return `${value.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${value === 1 ? "credit" : "credits"}`;
	return value.toLocaleString("en-US", {
		style: "currency",
		currency,
		maximumFractionDigits: 6,
	});
}

/** The price line beside Send. */
export function priceText(estimate: Estimate | undefined, jobs: number) {
	if (!estimate?.known) return "Price unknown";
	const { amount, currency, basis } = estimate;
	if (amount === 0) return "No extra charge";
	const about = { exact: "", maximum: "up to ", list: "about " }[basis];
	const one = about + amountText(amount, currency);
	const text =
		jobs > 1 ? `${one} each, ${about}${amountText(amount * jobs, currency)} in total` : one;
	return text.charAt(0).toUpperCase() + text.slice(1) + (basis === "list" ? " at list price" : "");
}
