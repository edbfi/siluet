<script lang="ts">
import { link, meta, page } from "#lib/components/gallery/gallery-styles.ts";
import { readCap } from "#lib/components/media/private-media.ts";
import { setWords } from "#lib/shared/gallery/image-set.ts";
import { shortJobId } from "#lib/shared/jobs/short-id.ts";
import type { PageProps } from "./$types";
import SavedItem from "./SavedItem.svelte";

let { data }: PageProps = $props();
const pair = $derived(data.pair);
const image = $derived(data.image);
const title = $derived(
	pair
		? "Video and last frame"
		: image?.layerCount !== undefined
			? "Image decomposition"
			: image?.members
				? setWords(image.series).title
				: image?.mime === "video/mp4"
					? "Video"
					: "Image",
);
const kind = $derived(pair ? "result" : title.toLowerCase());
</script>

<svelte:head><title>Saved {kind} · Siluet</title></svelte:head>
<!-- The tab's read cap, which browser journeys read from the built page (D5). -->
<section class={page} aria-labelledby="image-title" data-read-cap={readCap}>
	<a class={link} href="/gallery">Back to Gallery</a>
	<h1 id="image-title">{title} {shortJobId(image?.jobId ?? pair?.jobId ?? "")}</h1>
	{#if image}
		<SavedItem {data} {image} {kind} />
	{:else if pair}
		{#if pair.comparison === "mismatch"}
			<p role="note">The last frame has different dimensions from the video.</p>
		{:else if pair.comparison === "video-unavailable"}
			<p role="note">The video is unavailable for a size comparison.</p>
		{/if}
		<a class={link} href={`/jobs/${encodeURIComponent(pair.jobId)}`}>Check originals in Jobs</a>
		<p class={meta}>Exports go to the Siluet machine. Remove leaves exported copies alone.</p>
		{#each pair.members as member (`${pair.jobId}/${member.position}/${"revision" in member ? member.revision : ""}`)}
			{@const label = member.position === 1 ? "Video" : "Last frame"}
			<section class={page} aria-labelledby={`member-${member.position}`}>
				<h2 id={`member-${member.position}`}>{label}</h2>
				{#if "revision" in member}
					<SavedItem
						{data}
						image={{
							...member,
							jobId: pair.jobId,
							available: true,
							duration: "durationMs" in member ? member.durationMs / 1000 : null,
						}}
						pair={member.position}
						kind={label}
					/>
				{:else}
					<p>
						{label} {member.status === "missing" ? "not returned." : "is unavailable in Gallery."}
					</p>
				{/if}
			</section>
		{/each}
	{/if}
</section>
