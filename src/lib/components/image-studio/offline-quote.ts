// Price the same validated request that Image Studio uses for the outgoing preview.
import { derivedPricedInput, type ImageTemplate } from "../../shared/image-studio/derived-request";
import type { ImageQueueRow } from "../../shared/media-catalog/queue-row";
import { estimateCatalogPrice } from "../../shared/pricing/derived-estimate";
import type { PricingFeeds } from "../../shared/pricing/feeds";

export function derivedOfflineQuote(
	feeds: PricingFeeds,
	row: ImageQueueRow,
	request: ImageTemplate,
	nowMs: number,
) {
	return estimateCatalogPrice(feeds, row, derivedPricedInput(request), nowMs);
}
