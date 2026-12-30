<script lang="ts">
import { onMount } from "svelte";
import { type MediaItem, mediaUrl } from "#lib/core/media.ts";
import { css } from "#styled-system/css";
import { type PlaybackIssue, playability } from "./playability.ts";
import { mediaReady } from "./worker-client.ts";

let { item }: { item: MediaItem } = $props();
let video = $state<HTMLVideoElement>();
let issue = $state<PlaybackIssue>(null);
const watch = playability((next) => {
	issue = next;
});

onMount(() => {
	const player = video;
	if (!player) return;
	let open = true;
	void mediaReady().then((ready) => {
		if (!open) return;
		if (ready) player.src = mediaUrl(item.id);
		else issue = "failed";
	});
	return () => {
		open = false;
		// Dropping the element alone leaves its request and buffered frames alive for a while.
		player.removeAttribute("src");
		player.load();
	};
});
</script>

<!-- svelte-ignore a11y_media_has_caption -->
<!-- biome-ignore lint/a11y/useMediaCaption: Generated clips come without captions. -->
<video
	bind:this={video}
	{@attach watch}
	controls
	playsinline
	preload="metadata"
	aria-label={item.name}
	class={css({ display: "block", maxWidth: "100%", maxHeight: "inherit", margin: "auto" })}
	hidden={issue === "failed"}
></video>
{#if issue === "slow"}
	<p class={css({ padding: "1rem" })}>
		This browser may not be able to show this video. You can download it instead.
	</p>
{:else if issue === "failed"}
	<p class={css({ padding: "1rem" })} role="alert">
		This browser cannot play this video. Download it to watch it.
	</p>
{/if}
