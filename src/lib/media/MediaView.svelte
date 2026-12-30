<script lang="ts">
import Icon from "#lib/components/Icon.svelte";
import { type MediaItem, mediaUrl, shownAs } from "#lib/core/media.ts";
import { css } from "#styled-system/css";
import MediaImage from "./MediaImage.svelte";
import MediaVideo from "./MediaVideo.svelte";

let { item }: { item: MediaItem } = $props();
const kind = $derived(shownAs(item.type));
</script>

{#snippet closed(text: string)}
	<div
		class={css({
			display: "grid",
			placeItems: "center",
			alignContent: "center",
			gap: "0.5rem",
			width: "100%",
			minHeight: "14rem",
			padding: "1.5rem",
			color: "muted",
			textAlign: "center",
			"& svg": { width: "2rem", height: "2rem" },
		})}
	>
		<Icon name="file" />
		<p>{text}</p>
	</div>
{/snippet}

<!-- A file never changes under its ID, so another one starts afresh. -->
{#key item.id}
	{#if kind === "image"}
		<MediaImage
			url={mediaUrl(item.id)}
			alt={item.name}
			class={css({ display: "block", maxWidth: "100%", maxHeight: "inherit", margin: "auto" })}
		>
			{#snippet fallback()}
				{@render closed("This image could not be shown. Download it to open it.")}
			{/snippet}
		</MediaImage>
	{:else if kind === "video"}
		<MediaVideo {item} />
	{:else}
		{@render closed("The browser cannot show this file. Download it to open it.")}
	{/if}
{/key}
