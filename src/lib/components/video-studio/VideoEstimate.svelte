<script lang="ts">
import * as style from "#lib/components/studio/review-styles.ts";
import { reviewPriceReason } from "#lib/shared/image-studio/review-price.ts";
import type { PriceEstimate } from "#lib/shared/pricing/estimate.ts";
import { utcTime } from "#lib/shared/providers/inventory.ts";

let { quote, showApproximateCredits }: { quote: PriceEstimate; showApproximateCredits: boolean } =
	$props();
</script>

{#if quote.status !== "unknown" && quote.unit === "poyo_credit"}
	{@const priceLabel = quote.status === "maximum" ? "At most" : "Estimated"}
	<p>
		{priceLabel} {quote.perRequest} Poyo.ai credits ·
		<a
			href={`https://github.com/PoyoAPI/poyo-devtools/blob/${quote.revision}/artifacts/capability-catalog.json`}
			rel="noreferrer"
			>Public catalog, {quote.sourceDate.slice(0, 10)}</a
		>
	</p>
	<p class={style.note}>
		Public list rates can differ from the charge on your account. Task credits and wallet changes
		appear in Jobs.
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
	<p>Total unknown. {output ? "" : reviewPriceReason(quote)}</p>
	{#if quote.advertisedSecondRate}
		{@const rate = quote.advertisedSecondRate}
		<p>
			Public rate · {rate.credits} credits per {output ? "output" : "billed"} second ·
			<a
				href={`https://github.com/PoyoAPI/poyo-devtools/blob/${rate.revision}/artifacts/capability-catalog.json`}
				rel="noreferrer"
				>Poyo.ai, {rate.sourceDate.slice(0, 10)}</a
			>
			· Rate expires
			<time datetime={rate.expiresAt}>{utcTime(Date.parse(rate.expiresAt))}</time>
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
			<a href={rate.source.url} rel="noreferrer">ToAPIs, {rate.sourceDate.slice(0, 10)}</a>
			· Rate expires
			<time datetime={rate.expiresAt}>{utcTime(Date.parse(rate.expiresAt))}</time>
		</p>
	{/if}
{/if}
