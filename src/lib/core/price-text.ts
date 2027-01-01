import type { Estimate, Price } from "./price";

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

/** In place of a price that these fields would settle. */
export const priceNeeds = (labels: string[]) =>
	`Set ${new Intl.ListFormat("en-GB").format(labels)} to see the price`;

/** The price line beside Send. */
export function priceText(estimate: Estimate | undefined, jobs: number) {
	if (!estimate?.known) return "Price unknown";
	const { amount, currency, basis } = estimate;
	if (amount === 0) return "No extra charge";
	const about = { exact: "", maximum: "up to ", list: "about " }[basis];
	const one = about + amountText(amount, currency);
	const text =
		jobs > 1 ? `${one} per job, ${about}${amountText(amount * jobs, currency)} in total` : one;
	return text.charAt(0).toUpperCase() + text.slice(1) + (basis === "list" ? " at list price" : "");
}
