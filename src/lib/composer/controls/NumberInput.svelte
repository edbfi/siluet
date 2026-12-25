<script lang="ts">
import { caution, control as controlStyle } from "#lib/styles/controls.ts";
import type { ControlProps } from "./props.ts";
import Suggestions from "./Suggestions.svelte";

let { id, field, value, onchange, describedBy, invalid }: ControlProps<"number"> = $props();

let input: HTMLInputElement;
let unreadable = $state(false);
/** The value of the text now in the input. `1.` and `1` are the same number, so typing goes on. */
let typed: unknown;
$effect(() => {
	if (value === typed) return;
	typed = value;
	unreadable = false;
	input.value = value === undefined ? "" : String(value);
});

function read() {
	unreadable = input.validity.badInput;
	typed = input.value === "" ? undefined : input.valueAsNumber;
	onchange(typed as number | undefined);
}
</script>

<Suggestions label={field.label} items={field.control.suggestions} onpick={onchange}>
	<input
		bind:this={input}
		class={controlStyle}
		{id}
		type="number"
		inputmode={field.control.whole ? "numeric" : "decimal"}
		step={field.control.whole ? (field.schema.multipleOf ?? 1) : "any"}
		min={field.control.min}
		max={field.control.max}
		placeholder={field.fallback === undefined ? undefined : `Default: ${field.fallback}`}
		aria-describedby={describedBy}
		aria-invalid={invalid || unreadable}
		oninput={read}
	>
</Suggestions>
{#if unreadable}
	<p class={caution} role="status">Enter a number. Until then this field is not sent.</p>
{/if}
