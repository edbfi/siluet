<script lang="ts">
import { control as controlStyle } from "#lib/styles/controls.ts";
import type { ControlProps } from "./props.ts";
import Suggestions from "./Suggestions.svelte";

let { id, field, value, onchange, describedBy, invalid }: ControlProps<"text"> = $props();
</script>

<Suggestions label={field.label} items={field.control.suggestions} onpick={onchange}>
	<input
		class={controlStyle}
		{id}
		type="text"
		autocomplete="off"
		value={value ?? ""}
		placeholder={field.fallback === undefined ? undefined : `Default: ${field.fallback}`}
		aria-describedby={describedBy}
		aria-invalid={invalid}
		oninput={({ currentTarget }) => onchange(currentTarget.value || undefined)}
	>
</Suggestions>
