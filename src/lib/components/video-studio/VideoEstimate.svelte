<script lang="ts">
import * as style from "#lib/components/studio/review-styles.ts";
import type { PriceCopy } from "#lib/shared/image-studio/price-copy.ts";
import { reviewPriceReason } from "#lib/shared/image-studio/review-price.ts";
import type { PriceEstimate } from "#lib/shared/pricing/estimate.ts";
import { utcTime } from "#lib/shared/providers/inventory.ts";

let {
	quote,
	listRates,
	copy,
	showApproximateCredits,
}: {
	quote: PriceEstimate;
	listRates: string;
	copy: PriceCopy;
	showApproximateCredits: boolean;
} = $props();
const catalog = (revision: string) =>
	`https://github.com/PoyoAPI/poyo-devtools/blob/${revision}/artifacts/capability-catalog.json`;
</script>

{#snippet source(name: string, url: string, rate: { sourceDate: string; expiresAt: string })}
	<a href={url} rel="noreferrer">{name}, {rate.sourceDate.slice(0, 10)}</a>
	· Rate expires
	<time datetime={rate.expiresAt}>{utcTime(Date.parse(rate.expiresAt))}</time>
{/snippet}

{#if quote.status !== "unknown" && quote.unit === "poyo_credit"}
	{@const priceLabel = quote.status === "maximum" ? "At most" : "Estimated"}
	<p>
		{priceLabel} {quote.perRequest} Poyo.ai credits ·
		<a href={catalog(quote.revision)} rel="noreferrer"
			>Public catalog, {quote.sourceDate.slice(0, 10)}</a
		>
	</p>
	<p class={style.note}>
		{listRates}
	</p>
{:else if quote.status === "known" && quote.unit === "toapis_credit"}
	<p>
		Estimated ${quote.usd.perRequest} USD · approximately
		{quote.perRequest}
		ToAPIs credits ·
		<a href={quote.source.url} rel="noreferrer"> ToAPIs, {quote.sourceDate.slice(0, 10)} </a>
	</p>
{:else if quote.status === "unknown"}
	{@const output = quote.advertisedSecondRate?.unit === "output-second"}
	<p>Total unknown. {output ? "" : reviewPriceReason(quote, copy)}</p>
	{#if quote.advertisedSecondRate}
		{@const rate = quote.advertisedSecondRate}
		<p>
			Public rate · {rate.credits} credits per {output ? "output" : "billed"} second ·
			{@render source("Poyo.ai", catalog(rate.revision), rate)}
		</p>
	{/if}
	{#if quote.advertisedUnitRate?.unit === "million-total-tokens"}
		{@const rate = quote.advertisedUnitRate}
		<p>
			Public rate · ${rate.usd} per million total tokens
			{#if showApproximateCredits && rate.approximateCredits}
				(≈{rate.approximateCredits} ToAPIs credits)
			{/if}
			·
			{@render source("ToAPIs", rate.source.url, rate)}
		</p>
	{/if}
{/if}
