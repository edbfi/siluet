<script lang="ts">
import { onMount } from "svelte";
import { css } from "#styled-system/css";
import { loadImage } from "./load-image.ts";
import { type MediaItem, mediaUrl } from "./types.ts";
import { mediaReady } from "./worker-client.ts";

let { item }: { item: MediaItem } = $props();
let src = $state<string>();
let failed = $state(false);
let copy: string | undefined;
const stop = new AbortController();

async function loadCopy() {
	if (copy || stop.signal.aborted) {
		failed = true;
		return;
	}
	try {
		copy = await loadImage(mediaUrl(item.id), stop.signal);
		if (stop.signal.aborted) URL.revokeObjectURL(copy);
		else src = copy;
	} catch {
		failed = true;
	}
}
onMount(() => {
	void mediaReady().then((ready) => {
		if (ready) src = mediaUrl(item.id);
		else void loadCopy();
	});
	return () => {
		stop.abort();
		if (copy) URL.revokeObjectURL(copy);
	};
});
</script>

{#if failed}
	<p role="alert">This image could not be shown. Download it to open it.</p>
{:else if src}
	<img {src} alt={item.name} class={css({ display: "block", maxWidth: "100%" })} onerror={loadCopy}>
{/if}
