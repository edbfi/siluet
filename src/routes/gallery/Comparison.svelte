<script lang="ts">
import { MediaQuery } from "svelte/reactivity";
import Icon from "#lib/components/Icon.svelte";
import type { GalleryItem } from "#lib/core/contract.ts";
import ResultView from "#lib/jobs/ResultView.svelte";
import { iconAction, toolAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";

let {
	first,
	second,
	onclose,
}: {
	first: GalleryItem;
	second: GalleryItem;
	onclose: () => void;
} = $props();

let reversed = $state(false);
let split = $state(false);
const portrait = new MediaQuery("(max-width: 520px) and (orientation: portrait)");
const layout = $derived(!split ? "slider" : portrait.current ? "stack" : "side");
const pinned = $derived(reversed ? second : first);
const item = $derived(reversed ? first : second);
</script>

<dialog
	aria-label="Compare images"
	class={css({
		margin: 0,
		padding: "0 var(--gutter) var(--gutter)",
		width: "100%",
		height: "100%",
		maxWidth: "none",
		maxHeight: "none",
		border: 0,
		background: "canvas",
		color: "ink",
		"&[open]": {
			display: "grid",
			gridTemplateColumns: "minmax(0,1fr)",
			gridTemplateRows: "auto minmax(0,1fr)",
		},
	})}
	{@attach (dialog) => {
		dialog.showModal();
		return () => dialog.close();
	}}
	{onclose}
>
	<header
		class={css({
			display: "flex",
			alignItems: "center",
			flexWrap: "wrap",
			gap: "0.5rem",
			paddingBlock: "0.65rem",
		})}
	>
		<p class={css({ flex: "1 1 16rem", overflowWrap: "anywhere", lineClamp: 2 })}>
			{pinned.name} / {item.name}
		</p>
		<button
			class={[toolAction, css({ minHeight: "44px" })]}
			type="button"
			onclick={() => (reversed = !reversed)}
		>
			<Icon name="swap" /> Swap images
		</button>
		<button
			class={[toolAction, css({ minHeight: "44px" })]}
			type="button"
			onclick={() => (split = !split)}
		>
			<Icon name={split ? "compare" : portrait.current ? "stack" : "side"} />
			{split ? "Use slider" : portrait.current ? "Stack images" : "Side by side"}
		</button>
		<button
			class={[iconAction, css({ flex: "none", width: "44px" })]}
			type="button"
			aria-label="Close comparison"
			onclick={onclose}
		>
			<Icon name="remove" />
		</button>
	</header>
	<ResultView {item} {pinned} {layout} />
</dialog>
