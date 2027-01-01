<script lang="ts">
import type { Attachment } from "svelte/attachments";
import Icon from "#lib/components/Icon.svelte";
import { type MediaItem, mediaUrl, shownAs } from "#lib/core/media.ts";
import { css } from "#styled-system/css";
import MediaImage from "./MediaImage.svelte";
import { posterOf } from "./preview.ts";

/** A small picture of a file that fills the box around it. */
let { item, alt = "" }: { item: MediaItem; alt?: string } = $props();
const kind = $derived(shownAs(item.type));
const url = $derived(item.preview ?? (kind === "image" ? mediaUrl(item.id) : undefined));
let poster = $state<string | null>(null);
const videoId = $derived(item.id);

/** Makes a still once the box comes into view. */
const makePoster: Attachment = (box) => {
	const id = videoId;
	const controller = new AbortController();
	let address: string | undefined;
	const watch = new IntersectionObserver(async (entries) => {
		if (controller.signal.aborted || !entries.some(({ isIntersecting }) => isIntersecting)) return;
		watch.disconnect();
		const still = await posterOf(id, controller.signal);
		if (!still || controller.signal.aborted) return;
		address = URL.createObjectURL(still);
		poster = address;
	});
	watch.observe(box);
	return () => {
		watch.disconnect();
		controller.abort();
		if (address) URL.revokeObjectURL(address);
		poster = null;
	};
};
const fill = css({ display: "block", width: "100%", height: "100%", objectFit: "cover" });
</script>

{#snippet icon()}
	<Icon name={kind ?? "file"} />
{/snippet}

<span
	class={css({
		position: "relative",
		display: "grid",
		placeItems: "center",
		width: "100%",
		height: "100%",
		overflow: "hidden",
		background: "canvas",
		color: "muted",
		// The picture can change during a press, and a click needs what was pressed to stay.
		pointerEvents: "none",
	})}
	{@attach kind === "video" && !url && makePoster}
>
	{#if url}
		{#key url}
			<MediaImage {url} {alt} class={fill} lazy fallback={icon} />
		{/key}
	{:else if poster}
		<img src={poster} {alt} class={fill}>
	{:else}
		{@render icon()}
	{/if}
	{#if kind === "video" && (url || poster)}
		<span
			class={css({
				position: "absolute",
				insetBlockEnd: "0.35rem",
				insetInlineStart: "0.35rem",
				display: "grid",
				padding: "0.15rem",
				borderRadius: "5px",
				background: "overlay",
				color: "overlayInk",
				"& svg": { width: "0.95rem", height: "0.95rem", fill: "currentColor" },
			})}
		>
			<Icon name="play" />
		</span>
	{/if}
</span>
