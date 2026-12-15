// Price the same validated request that Image Studio uses for the outgoing preview.
import { derivedPricedInput, type ImageTemplate } from "../../shared/image-studio/derived-request";
import type { ImageCountRule } from "../../shared/media-catalog/image-counts";
import type { ImageQueueRow } from "../../shared/media-catalog/queue-row";
import { estimateCatalogPrice } from "../../shared/pricing/derived-estimate";
import type { PricingFeeds } from "../../shared/pricing/feeds";

export function derivedOfflineQuote(
	feeds: PricingFeeds,
	row: ImageQueueRow,
	request: ImageTemplate,
	nowMs: number,
	admission: ImageCountRule | undefined,
) {
	return estimateCatalogPrice(feeds, row, derivedPricedInput(request), nowMs, admission);
}
