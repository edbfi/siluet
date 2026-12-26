<script lang="ts">
import { controlBase } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import type { ControlProps } from "./props.ts";

let { id, field, value, onchange, describedBy, invalid }: ControlProps<"text"> = $props();
const main = $derived(field.name === "prompt");
</script>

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
