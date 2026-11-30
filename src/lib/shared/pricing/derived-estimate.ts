// The price of a derived Poyo.ai request (catalog engine spec, Pricing). A rate applies only on an
// exact fit: the selected v2 feed, a basis paired with it, the row's own digest in that basis, and
// a built request body whose values match a published tier or table cell.
import type { QueueRow } from "../media-catalog/queue-row";
import { creditUnits, formatCredits } from "./decimal";
import type { PriceEstimate } from "./estimate";
import { isPricingClock, isPricingRecord, parsePricingInstant } from "./feed";
import type { PricingFeeds } from "./feeds";
import {
	isFixedRate,
	isTableRate,
	isTierRate,
	type PoyoRate,
	type PriceTable,
	poyoConfirmationMs,
	poyoFeedExpiryMs,
	poyoTierKey,
	priceTableLevels,
} from "./poyo-feed";

type Reason = Extract<PriceEstimate, { status: "unknown" }>["reason"];
/** What the estimate reads of an image or a video Queue row. */
export type PricedRow = Pick<QueueRow, "rateKey" | "basis" | "price">;
/** A derived row queues one request with zero retries. */
const maxAttempts = 1;
const unknown = (reason: Reason): PriceEstimate => ({ status: "unknown", reason, maxAttempts });

/**
 * A sent value as a tier or table key: strings as sent, booleans and integers as their text, then
 * the collector's normalisation (`480*832` is `480x832`) and case folding. Anything else, such as
 * an object, NaN or a fraction, has no key.
 */
function lookupKey(value: unknown) {
	const text =
		typeof value === "string"
			? value
			: typeof value === "boolean" || (typeof value === "number" && Number.isInteger(value))
				? String(value)
				: undefined;
	return text === undefined ? undefined : poyoTierKey(text).toLowerCase();
}

/** The entry of a record whose key matches a sent value case-insensitively. */
function cell<T>(record: Readonly<Record<string, T>>, value: unknown): T | undefined {
	const wanted = lookupKey(value);
	if (wanted === undefined) return;
	return Object.entries(record).find(([key]) => key.toLowerCase() === wanted)?.[1];
}

/** A table's credits for the sent values, one level per bound field, or undefined. */
function tableCredits(
	table: PriceTable,
	dims: readonly string[],
	input: Readonly<Record<string, unknown>>,
) {
	let node: string | PriceTable | undefined = table;
	for (const dim of dims) {
		if (!isPricingRecord(node) || !Object.hasOwn(input, dim)) return;
		node = cell(node, input[dim]);
	}
	return typeof node === "string" ? node : undefined;
}

/** The credits one request costs at its rate, or why the estimate is unknown. */
function requestCredits(
	rate: PoyoRate,
	row: PricedRow,
	input: Readonly<Record<string, unknown>>,
): bigint | Reason {
	// A row's price binding and its rate's kind must agree: a table needs one, other kinds none.
	if (isTableRate(rate)) {
		const { price } = row;
		const perSecond = rate.kind === "per-second-table";
		if (!price || perSecond !== (price.seconds !== undefined)) return "rate-unavailable";
		if (priceTableLevels(rate.table) !== price.dims.length) return "rate-unavailable";
		const credits = tableCredits(rate.table, price.dims, input);
		if (credits === undefined) return "unsupported-input";
		if (!price.seconds) return creditUnits(credits);
		const seconds = input[price.seconds];
		if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= 0)
			return "unsupported-input";
		return creditUnits(credits) * BigInt(seconds);
	}
	if (row.price) return "rate-unavailable";
	if (isFixedRate(rate)) return creditUnits(rate.credits);
	if (isTierRate(rate)) {
		// A derived row queues one image per request (`n: 1` or no count field), so a per-image
		// tier charges once.
		const credits = cell(rate.resolutions, input.resolution);
		return credits === undefined ? "unsupported-input" : creditUnits(credits);
	}
	return "rate-unavailable";
}

/**
 * The estimate for a derived row's built request body (`body.input`, with the row's fixed values
 * and `n: 1`), so the quote prices what is sent. The server pairs the basis with the feed's body
 * digest before it offers either; this also requires the same revision.
 */
export function estimateDerivedPrice(
	{ poyo: feed, poyoBasis: basis }: PricingFeeds,
	row: PricedRow,
	input: Readonly<Record<string, unknown>>,
	nowMs: number,
): PriceEstimate {
	if (!isPricingClock(nowMs)) return unknown("invalid-clock");
	if (!feed) return unknown("missing-feed");
	if (nowMs < parsePricingInstant(feed.sourceDate)) return unknown("invalid-clock");
	const expiresAt = poyoFeedExpiryMs(feed, nowMs);
	if (nowMs >= expiresAt)
		return unknown(nowMs < poyoConfirmationMs(feed) ? "invalid-clock" : "expired-feed");
	// A v1 feed carries no derived rate, and its basis cannot pair with it.
	if (feed.version !== 2 || !basis || basis.revision !== feed.revision)
		return unknown("rate-unavailable");
	// A row without a rate key (an edit) never quotes: rates are keyed by model.
	const { rateKey } = row;
	if (
		rateKey === null ||
		!Object.hasOwn(basis.digests, rateKey) ||
		basis.digests[rateKey] !== row.basis ||
		!Object.hasOwn(feed.rates, rateKey)
	)
		return unknown("rate-unavailable");
	const credits = requestCredits(feed.rates[rateKey], row, input);
	if (typeof credits === "string") return unknown(credits);
	const perRequest = formatCredits(credits);
	return {
		status: "known",
		unit: "poyo_credit",
		perRequest,
		batch: perRequest,
		maxAttempts,
		sourceDate: feed.sourceDate,
		revision: feed.revision,
		expiresAt: new Date(expiresAt).toISOString(),
	};
}
