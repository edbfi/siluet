<script lang="ts">
import { css } from "#styled-system/css";
import type { ControlProps } from "./props.ts";

let { id, field, value, onchange, describedBy }: ControlProps<"switch"> = $props();

const on = $derived((value ?? field.fallback) === true);
const word = (state: unknown) => (state ? "On" : "Off");
const status = $derived(
	value !== undefined
		? word(value)
		: field.fallback === undefined
			? "Not set"
			: `Default: ${word(field.fallback).toLowerCase()}`,
);
</script>

<button
	type="button"
	role="switch"
	class={css({
		display: "inline-flex",
		alignItems: "center",
		gap: "0.6rem",
		width: "fit-content",
		minHeight: "44px",
		padding: "0 0.4rem 0 0",
		border: 0,
		background: "transparent",
		color: "ink",
		fontSize: "0.9rem",
		fontWeight: 400,
	})}
	{id}
	aria-checked={on}
	aria-describedby={[`${id}-status`, describedBy].filter(Boolean).join(" ")}
	onclick={() => onchange(!on)}
>
	<span
		class={[
			css({
				position: "relative",
				width: "2.6rem",
				height: "1.5rem",
				borderRadius: "999px",
				border: "1px solid {colors.border}",
				background: "canvas",
				transition: "background 150ms ease-out",
				"& > span": {
					position: "absolute",
					insetBlockStart: "50%",
					insetInlineStart: "0.2rem",
					width: "1rem",
					height: "1rem",
					borderRadius: "50%",
					background: "muted",
					transform: "translateY(-50%)",
					transition: "transform 150ms ease-out, background 150ms ease-out",
				},
				_motionReduce: { transition: "none", "& > span": { transition: "none" } },
			}),
			on && css({ "& > span": { transform: "translate(1.1rem, -50%)" } }),
			on &&
				value !== undefined &&
				css({
					background: "accent",
					borderColor: "accent",
					"& > span": { background: "accentInk" },
				}),
		]}
		aria-hidden="true"
	>
		<span></span>
	</span>
	<span id={`${id}-status`} class={value === undefined ? css({ color: "muted" }) : undefined}>
		{status}
	</span>
</button>
