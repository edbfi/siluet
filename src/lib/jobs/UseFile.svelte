<script lang="ts">
import Icon from "#lib/components/Icon.svelte";
import type { MediaItem } from "#lib/core/media.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import { fileUse, usesOf } from "./use-file.svelte.ts";

/** Buttons that take a saved file into a studio. */
let { item }: { item: MediaItem } = $props();
let problem = $state("");
const use = fileUse((text) => (problem = text));
const uses = $derived(usesOf(item));
</script>

{#if uses.length}
	<div class={css({ display: "flex", flexWrap: "wrap", gap: "0.5rem" })}>
		{#each uses as { output, name, title } (output)}
			<button
				type="button"
				class={[
					studioButton({ appearance: "secondary" }),
					css({ display: "inline-flex", alignItems: "center", gap: "0.5rem", minHeight: "44px" }),
				]}
				{title}
				aria-disabled={use.busy}
				onclick={() => use.start(item, output)}
			>
				<Icon name={output} />
				{name}
			</button>
		{/each}
		{#if problem}
			<p class={css({ width: "100%", color: "danger", fontSize: "0.85rem" })} role="alert">
				{problem}
			</p>
		{/if}
	</div>
{/if}
