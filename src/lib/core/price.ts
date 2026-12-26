import type { Json } from "./json";

/**
 * A price as data. CI builds it from what the provider publishes and the app calculates from it.
 * Provider text is never run as code.
 */
export type Price = {
	currency: "credits" | "USD";
	/** Absent when any condition in the provider's text is not understood. */
	rule?: PriceRule;
	/**
	 * `exact`: the charge for this request. `maximum`: the most it can cost.
	 * `list`: a public rate that an account may not get.
	 */
	basis: "exact" | "maximum" | "list";
	/** The provider's own words, shown when the rule is absent or gives no total. */
	text: string;
	/** When CI read the price, as an ISO date. */
	readAt: string;
};

export type PriceRule =
	| { kind: "number"; value: number }
	/**
	 * A request value, by path. `others` are more names that the provider accepts for it. Names that
	 * disagree make it unknown. `fallback` is the documented default for an omitted field.
	 */
	| { kind: "field"; path: string[]; others?: string[][]; fallback?: Json }
	/** `round` applies to the length of each clip before they are added up. */
	| { kind: "quantity"; name: Quantity; paths: string[][]; round?: "up" | "down" }
	/** Whether any of these texts holds one of the flags, such as `--turbo`. */
	| { kind: "flagged"; paths: string[][]; flags: string[] }
	/** The one row whose conditions all match. No match, or several, means the total is unknown. */
	| { kind: "table"; rows: { when: { on: PriceRule; equals: Json }[]; price: PriceRule }[] }
	| { kind: "sum" | "product" | "max" | "min"; of: PriceRule[] }
	| { kind: "difference" | "quotient"; left: PriceRule; right: PriceRule }
	| { kind: "ceil"; of: PriceRule };

/** What a price can depend on besides the request's own values. */
type Quantity =
	/** How many entries the fields hold. */
	| "count"
	/** Whether any of the fields is set. */
	| "present"
	/** Total length of the attached clips, in seconds. Unknown until the browser has read them. */
	| "seconds";

export type Estimate =
	| { known: true; amount: number; currency: Price["currency"]; basis: Price["basis"] }
	| { known: false; text: string };
