<script lang="ts">
import { modelKey } from "#lib/core/model.ts";
import { controlBase } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { getComposer } from "../composer.svelte.ts";
import PromptEnhancer from "../PromptEnhancer.svelte";
import type { ControlProps } from "./props.ts";

let { id, field, path, value, onchange, describedBy, invalid }: ControlProps<"text"> = $props();
const main = $derived(field.name === "prompt");
const composer = getComposer();
</script>

{#snippet original()}
	<textarea
		class={css(
			controlBase,
			{
				minHeight: "4.75rem",
				maxHeight: "60vh",
				resize: "vertical",
				fieldSizing: "content",
			},
			main && { minHeight: "7.5rem" },
		)}
		{id}
		rows={main ? 4 : 2}
		value={typeof value === "string" ? value : ""}
		placeholder={field.fallback === undefined ? undefined : `Default: ${field.fallback}`}
		aria-describedby={describedBy}
		aria-invalid={invalid}
		oninput={({ currentTarget }) => onchange(currentTarget.value || undefined)}
	></textarea>
{/snippet}
{#if main && path.length === 1 && composer.spec && composer.enhancer}
	{#key modelKey(composer.spec)}
		<PromptEnhancer
			{original}
			{id}
			output={composer.spec.output}
			config={composer.enhancer}
			prompt={typeof value === "string" ? value : ""}
			{onchange}
		/>
	{/key}
{:else}
	{@render original()}
{/if}
