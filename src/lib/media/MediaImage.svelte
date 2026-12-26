<script lang="ts">
import { onMount, type Snippet } from "svelte";
import type { ClassValue } from "svelte/elements";
import { loadImage } from "./load-image.ts";
import { mediaReady } from "./worker-client.ts";

let {
	url,
	alt,
	class: className,
	lazy = false,
	fallback,
}: {
	/** An address under `/media/`. */
	url: string;
	alt: string;
	class?: ClassValue;
	lazy?: boolean;
	/** Shown when the browser cannot show the image. */
	fallback: Snippet;
} = $props();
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
		copy = await loadImage(url, stop.signal);
		if (stop.signal.aborted) URL.revokeObjectURL(copy);
		else src = copy;
	} catch {
		failed = true;
	}
}
onMount(() => {
	void mediaReady().then((ready) => {
		if (ready) src = url;
		else void loadCopy();
	});
	return () => {
		stop.abort();
		if (copy) URL.revokeObjectURL(copy);
	};
});
</script>

{#if failed}
	{@render fallback()}
{:else if src}
	<img {src} {alt} class={className} loading={lazy ? "lazy" : "eager"} onerror={loadCopy}>
{/if}
