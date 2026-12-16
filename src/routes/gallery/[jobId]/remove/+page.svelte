<script lang="ts">
import { actions, link, page } from "#lib/components/gallery/gallery-styles.ts";
import SavedImageDetails from "#lib/components/gallery/SavedImageDetails.svelte";
import { removalWords, setWords } from "#lib/shared/gallery/image-set.ts";
import { shortJobId } from "#lib/shared/jobs/short-id.ts";
import { css } from "#styled-system/css";
import { enhance } from "$app/forms";
import type { PageProps } from "./$types";

let { data, form }: PageProps = $props();
const kind = $derived(
	data.image.layerCount !== undefined
		? "Image decomposition"
		: data.image.members
			? setWords(data.image.series).title
			: data.image.mime === "video/mp4"
				? "Video"
				: "Image",
);
const saved = $derived(data.image.set?.saved ?? data.image.members?.length ?? 0);
const members = $derived(removalWords(saved, data.image.series));
</script>

<svelte:head><title>Remove from Gallery · Siluet</title></svelte:head>
<section class={page} aria-labelledby="confirm-title">
	<h1 id="confirm-title">Remove from Gallery?</h1>
	<div>
		<strong>{kind} {shortJobId(data.image.jobId)}</strong>
		<SavedImageDetails {...data.image} />
	</div>
	<p>
		This deletes
		{data.image.layerCount !== undefined
			? "the base image, layers and layer details"
			: data.image.members
				? data.captured
					? "every original and preview for this job"
					: members
				: data.image.mime === "video/mp4"
					? "the video"
					: "the image"}
		from this device and stops saving. You can still find the job and any provider links in Jobs.
	</p>
	{#if (data.image.members || data.image.layerCount !== undefined) && data.linksExpired}
		<p role="note">
			The provider's links for this set have expired. After removal, Download again cannot recover
			it.
		</p>
	{/if}
	{#if form?.message}
		<p role="alert">{form.message}</p>
	{/if}
	<form method="POST" class={actions} use:enhance>
		<a class={link} href={`/gallery/${encodeURIComponent(data.image.jobId)}`}>Cancel</a>
		<button
			type="submit"
			name="confirm"
			value="remove"
			class={css({ background: "danger", color: "surface" })}
		>
			Remove from Gallery
		</button>
	</form>
</section>
