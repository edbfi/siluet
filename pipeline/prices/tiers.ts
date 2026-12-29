import type { Price } from "../../src/lib/core/price";
import type { JsonSchema } from "../../src/lib/core/schema";
import type { Corrections } from "../source";

/** The price tiers of one model, as the provider's price page shows them. */
export type Tiers = {
	/** What the page says about how the model is billed. */
	text: string[];
	rows: { labels: string[]; unit: string; price: string; addOn: string }[];
};

/** Gets the tiers out of a price page, by model ID. Throws when the page has a different layout. */
export function readTiers(_html: string): Map<string, Tiers> {
	throw new Error("Not written yet.");
}

/** Turns the tiers of a model into a rule. `problem` says why there is no total. */
export function tierPrice(
	_tiers: Tiers,
	_model: { id: string; input: JsonSchema },
	_corrections: Corrections,
	_readAt: string,
): { price: Price; problem?: string; needsReview?: true } {
	throw new Error("Not written yet.");
}
