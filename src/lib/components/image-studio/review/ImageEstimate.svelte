<script lang="ts">
import * as styles from "#lib/components/studio/review-styles.ts";
import { klingCreditsPerUsd } from "#lib/shared/gallery/kling-image-set.ts";
import type { DerivedWording, ReviewedRow } from "#lib/shared/image-studio/derived-review.ts";
import type { PriceCopy } from "#lib/shared/image-studio/price-copy.ts";
import {
	quotedCredits,
	quotedImagesLine,
	reviewPriceReason,
	reviewReferenceCharge,
	reviewReserve,
} from "#lib/shared/image-studio/review-price.ts";
import { sumAmounts } from "#lib/shared/pricing/decimal.ts";
import type { PriceEstimate } from "#lib/shared/pricing/estimate.ts";
import type { PricingProvider } from "#lib/shared/pricing/feeds.ts";
import { providerNames } from "#lib/shared/providers/connections.ts";

let {
	quote,
	selectedProvider,
	catalogRow,
	wording,
	pngSeries,
	maxAttempts,
	uploadCount,
	current,
	copy,
}: {
	quote: PriceEstimate | null;
	selectedProvider: PricingProvider | undefined;
	catalogRow: Pick<ReviewedRow, "price"> | null;
	wording: Pick<DerivedWording, "priceNotes" | "tier" | "priceConsent"> | null;
	pngSeries: boolean;
	maxAttempts: number;
	uploadCount: number;
	current: boolean;
	copy: PriceCopy;
} = $props();

const providerName = $derived(selectedProvider && providerNames[selectedProvider]);
// A maximum Poyo.ai reserves states how it settles (G7c).
const reserve = $derived(reviewReserve(quote, catalogRow?.price, copy));
</script>

{#snippet rateDates(sourceDate: string, expiresAt: string)}
	<p class={styles.note}>
		{selectedProvider === "toapis" ? "Feed collected" : "Rates dated"}
		<time datetime={sourceDate}>{sourceDate.slice(0, 10)}</time>
		· Expires
		<time datetime={expiresAt}
			>{current
				? `${new Date(expiresAt).toISOString().slice(0, 19).replace("T", " ")} UTC`
				: expiresAt.slice(0, 10)}</time
		>
	</p>
{/snippet}

<div class={styles.fact}>
	<dt class={styles.term}>Price</dt>
	<dd class={styles.detail} data-studio-price aria-live="polite">
		{#each wording?.priceNotes ?? [] as note (note)}
			<p class={styles.note}>{note}</p>
		{/each}
		{#if wording?.tier}
			<p data-studio-billed-tier>{wording.tier}</p>
		{/if}
		{#if uploadCount && selectedProvider === "toapis"}
			<p>
				{uploadCount === 1 ? "Upload cost" : "Upload costs"} unknown.
				{#if quote && quote.status !== "unknown"}
					The estimate below covers the edit.
				{/if}
			</p>
		{/if}
		{#if !catalogRow && selectedProvider === "toapis"}
			<span class={styles.note}>Standard-route pricing</span>
		{/if}
		{#if quote && quote.status !== "unknown" && "images" in quote && quote.images}
			<p data-studio-images-price>
				{quotedImagesLine(quote.images, providerName ?? "Poyo.ai")}
			</p>
		{/if}
		{#if quote?.status === "known"}
			<p>Estimated {quote.perRequest} {providerName} credits per request</p>
			{#if pngSeries && "images" in quote}
				<p>
					Estimated ${(Number(quote.perRequest) / klingCreditsPerUsd).toFixed(2)} USD for
					{quote.images?.count === 2 ? "both" : `all ${quote.images?.count}`} panels.
				</p>
				<!-- The series' rate covers one tier only, so this note goes with a known quote. -->
				<p class={styles.note}>
					The estimate assumes
					{quote.images?.count === 2 ? "both panels are" : `all ${quote.images?.count} panels are`}
					delivered.
				</p>
			{/if}
			{#if quote.unit === "toapis_credit"}
				<p>
					{catalogRow ? "Estimated" : "Standard-route estimate"} ${quote.usd.perRequest}
					USD.
				</p>
				{#if quote.referenceImages}
					<p>{reviewReferenceCharge(quote.referenceImages)}</p>
				{/if}
			{/if}
			{#if !current || maxAttempts > 1}
				<p>Estimated {quote.batch} {providerName} credits for the initial batch</p>
			{/if}
			{#if maxAttempts > 1}
				<p>
					Estimated {sumAmounts([quote.perRequest], maxAttempts)} {providerName} credits if all
					{maxAttempts} submissions are charged at this rate.
				</p>
			{/if}
			{@render rateDates(quote.sourceDate, quote.expiresAt)}
		{:else if quote?.status === "maximum"}
			<!-- A maximum is quoted in Poyo.ai credits only. -->
			<p>{quotedCredits(quote, "Poyo.ai")} per request</p>
			{#if reserve}
				<p class={styles.note} data-studio-reserve>{reserve}</p>
			{/if}
			{@render rateDates(quote.sourceDate, quote.expiresAt)}
		{:else if quote?.status === "unknown"}
			<p>
				{wording?.priceConsent ? "Total unknown." : "Unknown."} {reviewPriceReason(quote, copy)}
			</p>
			{#if quote.advertisedUnitRate?.unit === "delivered-image"}
				{@const rate = quote.advertisedUnitRate}
				<a href={rate.source.url} rel="noreferrer">ToAPIs model guide</a>
				{@render rateDates(rate.sourceDate, rate.expiresAt)}
			{/if}
		{:else}
			<p>Unknown. Complete the request to see an estimate.</p>
		{/if}
	</dd>
</div>
