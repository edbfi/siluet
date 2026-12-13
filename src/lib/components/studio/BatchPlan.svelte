<script lang="ts">
import { preparing } from "#lib/shared/activity/queue-intent.ts";
import * as style from "../image-studio/image-review-styles.ts";
import { type BatchReview, copyLine, firstUploads } from "./batch.ts";
import type { StudioComposer } from "./composer.svelte.ts";

let {
	composer,
	review,
	accepted = $bindable(false),
	disabled = false,
	files = [],
}: {
	composer: StudioComposer;
	review: BatchReview | null;
	accepted?: boolean;
	disabled?: boolean;
	files?: Parameters<typeof firstUploads>[0];
} = $props();
const plan = $derived(review?.batch);
</script>

<div class={style.detail} aria-live="polite">
	{#if composer.lastJob}
		<p>Job queued. <a href={`/jobs/${encodeURIComponent(composer.lastJob)}`}>View job</a></p>
	{/if}
	{#if composer.message}
		<p>{composer.message}</p>
	{/if}
	{#if composer.waiting}
		<p>{composer.queuing ? preparing : "Preparing files · will open Review when ready"}</p>
		<button type="button" class={style.queue} onclick={() => composer.cancel()}>Cancel</button>
	{:else if plan}
		<p class={style.exposure}>
			{plan.position === 1 ? "Starts a new batch." : `Adds job ${plan.position} to this batch.`}
		</p>
		{#each plan.terms.slots as slot, index (slot.position)}
			<p class={style.note}>{copyLine(slot, plan.status[index])}</p>
		{/each}
		{#if plan.terms.requiresUploadConsent}
			<p class={style.note}>The cost of new uploads to ToAPIs is unknown.</p>
		{/if}
		{#if plan.status.includes("no-expiry")}
			<p class={style.note}>
				If ToAPIs reports a copy unusable, another upload needs fresh Review and consent.
			</p>
		{/if}
		{#if review?.provisional}
			<p class={style.note}>
				Keep this tab open until preparation finishes. Review expires at
				<time datetime={new Date(review.deadline).toISOString()}
					>{new Date(review.deadline).toISOString().slice(11, 19)} UTC</time
				>.
			</p>
			{#if review.unresolved.length}
				<p>Waiting for {review.unresolved.join(", ")}. Check the final Review before queuing.</p>
			{/if}
		{/if}
	{:else if composer.unchanged}
		<p class={style.exposure}>Adds job {composer.nextPosition} to this batch.</p>
		{#if composer.preview}
			{@const preview = composer.preview}
			{#each preview.slots as slot, index (slot.position)}
				<p class={style.note}>{copyLine(slot, preview.status[index])}</p>
			{/each}
		{:else if files.length}
			<p class={style.note}>Review confirms which uploads can be reused.</p>
		{/if}
	{:else if composer.sameDraft && files.some(({ copy }) => !copy.stage)}
		<p class={style.note}>The batch and uploads depend on the prepared files.</p>
	{:else}
		<p class={style.exposure}>Starts a new batch.</p>
		{#each firstUploads(files) as group (group[0])}
			<p class={style.note}>
				{group.length === 1 ? "Slot" : "Slots"} {group.join(", ")} · First upload
			</p>
		{/each}
		{#if files.length > 1 && files.some(({ copy }) => !copy.stage)}
			<p class={style.note}>Matching files can share one upload once prepared.</p>
		{/if}
	{/if}
</div>
{#if plan?.terms.requiresUploadConsent &&
	!composer.waiting &&
	!(review?.provisional && review.unresolved.length)}
	<label class={style.consent}
		><input type="checkbox" {disabled} bind:checked={accepted}>I accept the unknown cost of the new
		uploads.</label
	>
{/if}
