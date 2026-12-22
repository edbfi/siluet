import type { PriceEstimate } from "../pricing/estimate";

type UnknownReason = Extract<PriceEstimate, { status: "unknown" }>["reason"];

/** Why a price is unknown and how a reserve settles. Each composer's page load sends this copy. */
export const priceCopy = {
	"unsupported-provider": "Local rates do not cover this provider.",
	"unsupported-model": "Local rates do not cover this model.",
	"unsupported-input": "Local rates do not cover these options.",
	"missing-feed": "No local rate feed is available.",
	"expired-feed": "The local rate evidence is 30 days old or older.",
	"invalid-clock": "The current time does not match the local rate evidence.",
	"rate-unavailable": "No local rate is available for this request.",
	"billed-seconds-unknown": "Poyo.ai publishes a rate per billed second.",
	"delivery-count-unknown": "Delivery count unknown.",
	"token-usage-unknown": "The total depends on token usage.",
	"count-unpriced": "Billing for more than one image is not documented.",
	"count-unestimated": "No local estimate is available for more than one image.",
	"output-second": "Poyo.ai publishes a rate per output second.",
	reserve:
		"Poyo.ai reserves this amount when it accepts the request. If the request succeeds, it charges the lower of this amount and the usage it measures.",
} satisfies Record<UnknownReason | "output-second" | "reserve", string>;

export type PriceCopy = Readonly<typeof priceCopy>;
