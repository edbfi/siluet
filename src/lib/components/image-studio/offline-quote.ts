// The quote a derived image Review shows offline, before any Review request: the estimate of the
// request body the draft builds (its options, the row's fixed values and its `n`), as the server
// prices it at Review and at the claim.
import type { DerivedDraft } from "../../shared/image-studio/derived";
import { buildDerivedFor, derivedPricedInput } from "../../shared/image-studio/derived-request";
import type { ImageQueueRow } from "../../shared/media-catalog/queue-row";
import { estimateCatalogPrice } from "../../shared/pricing/derived-estimate";
import type { PricingFeeds } from "../../shared/pricing/feeds";

export function derivedOfflineQuote(
	feeds: PricingFeeds,
	row: ImageQueueRow,
	draft: DerivedDraft,
	nowMs: number,
) {
	return estimateCatalogPrice(feeds, row, derivedPricedInput(buildDerivedFor(row, draft)), nowMs);
}
