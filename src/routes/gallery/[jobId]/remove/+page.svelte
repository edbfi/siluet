<script lang="ts">
import { actions, link, page } from "#lib/components/gallery/gallery-styles.ts";
import SavedImageDetails from "#lib/components/gallery/SavedImageDetails.svelte";
import { shortJobId } from "#lib/shared/jobs/short-id.ts";
import { css } from "#styled-system/css";
import { enhance } from "$app/forms";
import type { PageProps } from "./$types";

let { data, form }: PageProps = $props();
const selected = $derived(data.selected);
</script>

<svelte:head><title>Remove from Gallery · Siluet</title></svelte:head>

<section class={page} aria-labelledby="confirm-title">
	<h1 id="confirm-title">{selected ? "Remove both files?" : "Remove from Gallery?"}</h1>
	<div>
		<strong>{data.kind} {shortJobId(data.jobId)}</strong>
		{#if selected}
			<SavedImageDetails
				{...selected}
				duration={"durationMs" in selected ? selected.durationMs / 1000 : null}
			/>
		{:else if data.image}
			<SavedImageDetails {...data.image} />
		{/if}
	</div>
	<p>{data.description}</p>
	{#if data.linksExpired}
		<p role="note">
			The provider's links for this set have expired. After removal, Download again cannot recover
			it.
		</p>
	{/if}
	{#if form?.message}
		<p role="alert">{form.message}</p>
	{/if}
	{#if selected && form?.message}
		<a class={link} href="/gallery">Back to Gallery</a>
	{:else}
		<form method="POST" class={actions} use:enhance>
			<a class={link} href={`/gallery/${encodeURIComponent(data.jobId)}`}>Cancel</a>
			{#if selected}
				<input type="hidden" name="position" value={selected.position}>
				<input type="hidden" name="revision" value={selected.revision}>
			{/if}
			<button
				type="submit"
				name="confirm"
				value={selected ? "remove-both" : "remove"}
				class={css({ background: "danger", color: "surface" })}
			>
				{selected ? "Remove both" : "Remove from Gallery"}
			</button>
		</form>
	{/if}
</section>
