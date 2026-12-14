<script lang="ts">
import { privateSource } from "#lib/components/media/private-media.ts";
import { meta, viewer } from "./gallery-styles.ts";

let {
	src,
	preview,
	mime,
	width,
	height,
	large,
	alt,
	unavailable,
}: {
	src: string;
	preview?: string;
	mime: string;
	width: number;
	height: number;
	large: boolean;
	alt: string;
	unavailable: (permanent?: boolean) => void;
} = $props();

let opened = $state(false);
let failed = $state(false);
</script>

{#if large && !opened}
	{#if preview && !failed}
		<img
			class={viewer}
			alt="Cropped preview"
			{@attach privateSource(preview, "image/webp", "thumbnail", { failed: () => (failed = true) })}
		>
	{:else if failed}
		<p class={meta}>Preview unavailable</p>
	{/if}
	<div>
		<p class={meta}>
			Opening this large image can use a lot of memory. Export it to save a copy without loading it
			in this tab.
		</p>
		<button type="button" onclick={() => (opened = true)}>Load full-size image</button>
	</div>
{:else}
	<img
		{@attach privateSource(src, mime, "image", { failed: unavailable })}
		onerror={() => unavailable(false)}
		{alt}
		class={viewer}
		{width}
		{height}
	>
{/if}
