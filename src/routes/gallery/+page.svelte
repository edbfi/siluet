<script lang="ts">
import MediaImage from "#lib/media/MediaImage.svelte";
import MediaVideo from "#lib/media/MediaVideo.svelte";
import { shownAs } from "#lib/media/types.ts";
import { css } from "#styled-system/css";
import type { PageProps } from "./$types";
import DownloadButton from "./DownloadButton.svelte";

let { data }: PageProps = $props();
const list = css({
	display: "grid",
	gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 18rem), 1fr))",
	gap: "1.5rem",
	margin: "1.5rem 0 0",
	padding: 0,
	listStyle: "none",
	"& > li": { display: "grid", alignContent: "start", justifyItems: "start", gap: "0.5rem" },
});
</script>

<svelte:head><title>Gallery · Siluet</title></svelte:head>
<h1>Gallery</h1>
{#if data.items.length}
	<ul class={list}>
		{#each data.items as item (item.id)}
			{@const kind = shownAs(item.type)}
			<li>
				{#if kind === "image"}
					<MediaImage {item} />
				{:else if kind === "video"}
					<MediaVideo {item} />
				{/if}
				<span class={css({ overflowWrap: "anywhere" })}>{item.name}</span>
				<DownloadButton {item} />
			</li>
		{/each}
	</ul>
{:else}
	<p class={css({ color: "muted" })}>Your finished images and videos will appear here.</p>
{/if}
