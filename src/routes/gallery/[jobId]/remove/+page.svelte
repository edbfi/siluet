<script lang="ts">
import { actions, link, page } from "#lib/components/gallery/gallery-styles.ts";
import SavedImageDetails from "#lib/components/gallery/SavedImageDetails.svelte";
import { removalWords, setWords } from "#lib/shared/gallery/image-set.ts";
import { shortJobId } from "#lib/shared/jobs/short-id.ts";
import { css } from "#styled-system/css";
import { enhance } from "$app/forms";
import type { PageProps } from "./$types";

let { data, form }: PageProps = $props();
const image = $derived(data.image);
const kind = $derived(
	image.layerCount !== undefined
		? "Image decomposition"
		: image.members
			? setWords(image.series).title
			: image.mime === "video/mp4"
				? "Video"
				: "Image",
);
const saved = $derived(image.set?.saved ?? image.members?.length ?? 0);
const members = $derived(removalWords(saved, image.series));
</script>

<svelte:head><title>Remove from Gallery · Siluet</title></svelte:head>
<section class={page} aria-labelledby="confirm-title">
	<h1 id="confirm-title">Remove from Gallery?</h1>
	<div>
		<strong>{kind} {shortJobId(image.jobId)}</strong>
		<SavedImageDetails {...image} />
	</div>
	<p>
		This deletes
		{image.layerCount !== undefined
			? "the base image, layers and layer details"
			: image.members
				? data.captured
					? "every original and preview for this job"
					: members
				: image.mime === "video/mp4"
					? "the video"
					: "the image"}
		from this device and stops saving. You can still find the job and any provider links in Jobs.
	</p>
	{#if (image.members || image.layerCount !== undefined) && data.linksExpired}
		<p role="note">
			The provider's links for this set have expired. After removal, Download again cannot recover
			it.
		</p>
	{/if}
	{#if form?.message}
		<p role="alert">{form.message}</p>
	{/if}
	<form method="POST" class={actions} use:enhance>
		<a class={link} href={`/gallery/${encodeURIComponent(image.jobId)}`}>Cancel</a>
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
