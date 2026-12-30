<script lang="ts">
import { controlBase } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { getComposer } from "../composer.svelte.ts";
import type { ControlProps } from "./props.ts";

let { id, field, value, onchange, describedBy, invalid }: ControlProps<"text"> = $props();
const main = $derived(field.name === "prompt");
const composer = getComposer();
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
		main && {
			minHeight: "clamp(10rem, 19svh, 13.75rem)",
			fontFamily: "display",
			fontSize: "1.3125rem",
			fontWeight: 400,
			lineHeight: 1.36,
			letterSpacing: "-0.01em",
			padding: "0.95rem",
		},
	)}
	{id}
	rows={main ? 4 : 2}
	value={typeof value === "string" ? value : ""}
	placeholder={field.fallback !== undefined
		? `Default: ${field.fallback}`
		: main
			? composer.spec?.output === "video"
				? "Describe the movement…"
				: "Describe the image…"
			: undefined}
	aria-describedby={describedBy}
	aria-invalid={invalid}
	oninput={({ currentTarget }) => onchange(currentTarget.value || undefined)}
></textarea>
