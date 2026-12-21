import type { QueuePrice } from "../media-catalog/queue-row";
import {
	estimateDecodedImagePrice,
	estimatePrice,
	type PriceEstimate,
	type PriceInput,
	type QuotedImages,
	type ToapisReferenceImages,
} from "../pricing/estimate";
import { parsePricingInstant } from "../pricing/feed";
import type { PricingFeeds, PricingProvider } from "../pricing/feeds";

export type ReviewPricingInput = Omit<PriceInput, "provider" | "count" | "retryLimit"> & {
	readonly provider: PricingProvider;
};

export const reviewBatchCounts = [1, 2, 3, 4, 5] as const;
export const reviewRetryLimits = [0, 1, 2, 3] as const;
type Batch = Readonly<{ count: number; retryLimit: number }>;

export function maximumReviewAttempts({ count, retryLimit }: Batch): number {
	return count * (1 + retryLimit);
}

export function estimateReviewPrice(
	feeds: PricingFeeds,
	input: ReviewPricingInput,
	batch: Batch,
	nowMs: number,
): PriceEstimate {
	return estimatePrice(feeds[input.provider], { ...input, ...batch }, nowMs);
}

/** Estimate Image Studio Review from the feeds the server decoded before sending them. */
export function estimateDecodedImageReviewPrice(
	feeds: PricingFeeds,
	input: ReviewPricingInput,
	batch: Batch,
	nowMs: number,
): PriceEstimate {
	return estimateDecodedImagePrice(feeds[input.provider], { ...input, ...batch }, nowMs);
}

const priceReasons = {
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
} satisfies Record<Extract<PriceEstimate, { status: "unknown" }>["reason"], string>;

export function reviewPriceReason(estimate: PriceEstimate): string | undefined {
	if (estimate.status !== "unknown") return;
	if (estimate.advertisedSecondRate?.unit === "output-second")
		return "Poyo.ai publishes a rate per output second.";
	const rate = estimate.advertisedUnitRate;
	if (rate?.unit === "delivered-image")
		return `The global rate is $${rate.usd} (about ${rate.approximateCredits} ToAPIs credits) per delivered image.`;
	return priceReasons[estimate.reason];
}

/** The per-reference charge included in a known ToAPIs edit estimate. */
export function reviewReferenceCharge(
	references: ToapisReferenceImages | undefined,
): string | undefined {
	if (!references) return;
	const { count, usdEach, approximateCreditsEach } = references;
	const rate = `$${usdEach} (≈${approximateCreditsEach} credits)`;
	return count === 1
		? `Includes 1 reference image at ${rate}.`
		: `Includes ${count} reference images at ${rate} each.`;
}

/** A known or maximum quote's per-request credits as Review and Jobs state them. */
export function quotedCredits(
	quote: Extract<PriceEstimate, { status: "known" | "maximum" }>,
	providerName: string,
) {
	const credits = `${quote.perRequest} ${providerName} credits`;
	return quote.status === "maximum" ? `At most ${credits}` : credits;
}

/**
 * Review's line for a quote of N images: each image's credits, plus the references a per-reference
 * charge counts once, so the line sums to the quote's total.
 */
export function quotedImagesLine(images: QuotedImages, providerName: string) {
	const line = `${images.count} images × ${images.each} ${providerName} credits`;
	const { references } = images;
	if (!references) return line;
	const noun = references.count === 1 ? "reference" : "references";
	return `${line} + ${references.count} ${noun} × ${references.each} ${providerName} credits`;
}

/**
 * Review's settlement sentence under a maximum Poyo.ai reserves (gpt-image-2.5/2.6 Flare and
 * Sunburst): only on a maximum quote whose row binds the reserve.
 */
export function reviewReserve(
	quote: PriceEstimate | null | undefined,
	price: QueuePrice | undefined,
): string | undefined {
	if (quote?.status !== "maximum" || price?.maximum !== "reserve") return;
	return "Poyo.ai reserves this amount when it accepts the request. If the request succeeds, it charges the lower of this amount and the usage it measures.";
}

export function reviewPriceExpiry(estimate: PriceEstimate | undefined): number | undefined {
	const expiry =
		estimate?.status === "unknown"
			? (estimate.advertisedUnitRate?.expiresAt ?? estimate.advertisedSecondRate?.expiresAt)
			: estimate?.expiresAt;
	if (expiry !== undefined) return parsePricingInstant(expiry);
}

const maximumTimerDelay = 2_147_483_647;
type ReviewTimer = {
	now: () => number;
	schedule: (callback: () => void, milliseconds: number) => () => void;
};

const systemTimer: ReviewTimer = {
	now: () => Date.now(),
	schedule(callback, milliseconds) {
		const timer = setTimeout(callback, milliseconds);
		return () => clearTimeout(timer);
	},
};

export function watchReviewExpiry(
	expiresAt: number | undefined,
	update: (nowMs: number) => void,
	timer = systemTimer,
) {
	let cancel: (() => void) | undefined;
	function stop() {
		cancel?.();
		cancel = undefined;
	}
	function refresh() {
		stop();
		const now = timer.now();
		update(now);
		if (expiresAt !== undefined && now < expiresAt)
			cancel = timer.schedule(refresh, Math.min(expiresAt - now, maximumTimerDelay));
	}
	refresh();
	return { refresh, stop };
}

export function observeReviewExpiry(
	expiresAt: number | undefined,
	update: (nowMs: number) => void,
) {
	const watch = watchReviewExpiry(expiresAt, update);
	window.addEventListener("focus", watch.refresh);
	document.addEventListener("visibilitychange", watch.refresh);
	return () => {
		watch.stop();
		window.removeEventListener("focus", watch.refresh);
		document.removeEventListener("visibilitychange", watch.refresh);
	};
}
