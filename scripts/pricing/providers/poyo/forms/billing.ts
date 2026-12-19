import type { QueueOperation } from "../../../../../src/lib/shared/media-catalog/queue-row.ts";
import type { BilledTier } from "../../../../../src/lib/shared/media-catalog/schema.ts";

/** Marks a billing number that may take any positive credit value: a price the digest binds. */
export const price = Object.freeze({ price: true });
type Price = typeof price;
type Rule = { readonly [field: string]: string | number | null | Price | Rule };

/** A reviewed public page a mapping rests on, as `page-reviews.json` records it. */
export type FormPage = {
	readonly url: string;
	readonly sha256: string;
	readonly accessed: string;
	/** The page's lines the mapping copies, verbatim at that SHA-256. */
	readonly lines: readonly string[];
};

/**
 * One level of the priced billing field, from the outside in: an option the request sends, its
 * billing keys and any map from sent values to billing keys; the tier its size field's billed-tier
 * rule computes; or a selection the operation fixes. `keysBy` names the exact keys under each
 * parent key where the table is ragged (`very_low` only in the 2K tier); `keys` is their union.
 */
export type FormStep =
	| {
			readonly wire: string;
			readonly keys: readonly string[];
			readonly map?: Readonly<Record<string, string>>;
			readonly keysBy?: Readonly<Record<string, readonly string[]>>;
	  }
	| { readonly tier: string; readonly keys: readonly string[] }
	| { readonly fixed: string; readonly keys: readonly string[] };

export type PriceForm = {
	readonly model: string;
	/** The operation it prices. An omitted operation uses the model’s bare text key. */
	readonly operation?: QueueOperation;
	/** Requested-second and combined frame rates bind the reviewed billing and input schema together. */
	readonly basis?: string;
	readonly kind:
		| "per-request"
		| "per-second"
		| "per-image-by-resolution"
		| "per-request-table"
		| "per-second-table"
		| "per-second-frame-table"
		| "per-request-maximum-table"
		| "per-request-reference-table";
	/** Every billing field but the priced one, exactly: type, unit, formula and parameter texts. */
	readonly rule: Rule;
	/** The billing field that holds the prices, and its levels. */
	readonly prices: {
		readonly field: string;
		readonly steps: readonly FormStep[];
		/** Unit-only rates may require exact values as well as table keys. */
		readonly expected?: Rule | number;
	};
	/** A per-second rate's billed seconds: the request field that sends them. */
	readonly seconds?: "duration";
	/** The reviewed page a fixed selection or a value map rests on. */
	readonly page?: FormPage;
	readonly pricingFaqs?: readonly { readonly url: string; readonly sha256: string }[];
	/** The billing parameter whose text a value map rests on. */
	readonly quote?: string;
	/** A reference table's per-reference charge: its billing field and the arrays it counts. */
	readonly references?: { readonly credits: string; readonly wires: readonly string[] };
	/** The billed-tier rule of a `tier` step, and the billing parameter whose text it rests on. */
	readonly tier?: { readonly rule: BilledTier; readonly parameter: string };
};
