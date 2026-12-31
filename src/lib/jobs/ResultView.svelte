<script lang="ts">
import Icon from "#lib/components/Icon.svelte";
import type { MediaItem } from "#lib/core/media.ts";
import MediaView from "#lib/media/MediaView.svelte";
import { countUse } from "#lib/session/use.ts";
import { iconAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";

let {
	item,
	pinned,
	layout,
}: {
	item: MediaItem;
	pinned?: MediaItem;
	layout: "slider" | "side" | "stack";
} = $props();

let split = $state(50);
let dialog: HTMLDialogElement;
let focused = $state(false);
export function expand() {
	countUse();
	dialog.showModal();
	focused = true;
}

const frame = css({
	position: "relative",
	display: "grid",
	gridTemplateColumns: "minmax(0, 1fr)",
	gridTemplateRows: "minmax(0, 1fr)",
	width: "100%",
	height: "100%",
	minHeight: 0,
	minWidth: 0,
	gap: "2px",
	"&[data-layout=side]": { gridTemplateColumns: "repeat(2,minmax(0,1fr))" },
	"&[data-layout=stack]": { gridTemplateRows: "repeat(2,minmax(0,1fr))" },
	"&:has(input:focus-visible)": { outline: "2px solid {colors.accent}", outlineOffset: "3px" },
});
const mount = css({
	minHeight: 0,
	minWidth: 0,
	maxHeight: "100%",
	overflow: "hidden",
	borderRadius: "6px",
	display: "grid",
	placeItems: "center",
	gridTemplateRows: "minmax(0,1fr)",
	"& > img, & > video": {
		width: "100%",
		height: "100%",
		minWidth: 0,
		minHeight: 0,
		objectFit: "contain",
	},
	"&[data-over=true]": { position: "absolute", inset: 0, background: "canvas" },
});
</script>

{#snippet picture()}
	<div class={frame} data-layout={layout}>
		{#if pinned}
			<div class={mount}><MediaView item={pinned} /></div>
		{/if}
		<div
			class={mount}
			data-over={!!pinned && layout === "slider"}
			style:clip-path={pinned && layout === "slider" ? `inset(0 0 0 ${split}%)` : undefined}
		>
			<MediaView {item} />
		</div>
		{#if pinned && layout === "slider"}
			<div
				class={css({
					position: "absolute",
					insetBlock: 0,
					width: "2px",
					background: "overlayInk",
					boxShadow: "0 0 4px {colors.overlay}",
					display: "grid",
					placeItems: "center",
					pointerEvents: "none",
					transform: "translateX(-50%)",
				})}
				style:left={`${split}%`}
			>
				<span
					class={css({
						display: "grid",
						placeItems: "center",
						width: "2rem",
						height: "2rem",
						borderRadius: "50%",
						background: "overlayInk",
						color: "overlay",
						position: "absolute",
					})}
				>
					<Icon name="swap" />
				</span>
			</div>
			<input
				class={css({
					position: "absolute",
					inset: 0,
					width: "100%",
					height: "100%",
					margin: 0,
					opacity: 0,
					cursor: "ew-resize",
				})}
				type="range"
				min="0"
				max="100"
				aria-label="Compare results"
				bind:value={split}
			>
		{/if}
	</div>
{/snippet}

{#if !focused}
	{@render picture()}
{/if}
<dialog
	class={css({
		margin: 0,
		padding: "0 1.25rem 1.25rem",
		width: "100%",
		height: "100%",
		maxWidth: "none",
		maxHeight: "none",
		border: 0,
		background: "canvas",
		color: "ink",
		"&[open]": {
			display: "grid",
			gridTemplateColumns: "minmax(0, 1fr)",
			gridTemplateRows: "auto minmax(0,1fr)",
		},
	})}
	aria-label="Full-size preview"
	bind:this={dialog}
	onclose={() => (focused = false)}
>
	<div
		class={css({
			display: "flex",
			alignItems: "center",
			justifyContent: "space-between",
			gap: "1rem",
			paddingBlock: "0.35rem",
		})}
	>
		<span class={css({ overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" })}>
			{pinned ? `${pinned.name} / ${item.name}` : item.name}
		</span>
		<button
			class={[iconAction, css({ maxWidth: "2.75rem" })]}
			type="button"
			aria-label="Close preview"
			onclick={() => dialog.close()}
		>
			<Icon name="remove" />
		</button>
	</div>
	{#if focused}
		{@render picture()}
	{/if}
</dialog>
