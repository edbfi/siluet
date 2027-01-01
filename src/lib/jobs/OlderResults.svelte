<script lang="ts" generics="Item">
import { textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import type { Library } from "./library.svelte.ts";

let { list }: { list: Library<Item> } = $props();
</script>

{#if list.next}
	<div
		class={css({
			display: "grid",
			justifyItems: "center",
			gap: "0.5rem",
			marginBlockStart: "1.5rem",
		})}
	>
		<button
			type="button"
			class={[studioButton({ appearance: "secondary" }), css({ minHeight: "44px" })]}
			disabled={list.busy}
			onclick={() => list.move({ after: list.next })}
		>
			{list.busy ? "Loading…" : list.view === "gallery" ? "Load more" : "Older jobs"}
		</button>
		{#if list.bottom && list.busy}
			<p role="status">{list.progress}</p>
			<button type="button" class={textAction} onclick={list.cancel}>Cancel search</button>
		{:else if list.bottom && list.problem}
			<p role="alert" class={css({ color: "danger" })}>{list.problem}</p>
		{/if}
	</div>
{/if}
