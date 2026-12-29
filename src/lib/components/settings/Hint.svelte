<script lang="ts">
import { usePopover } from "@ark-ui/svelte/popover";
import type { Snippet } from "svelte";
import { css } from "#styled-system/css";

let { label, children }: { label: string; children: Snippet } = $props();

const id = $props.id();
let hovering = $state(false);
const hint = usePopover(() => ({
	id,
	portalled: false,
	autoFocus: false,
	restoreFocus: !hovering,
	positioning: { gutter: 0, overflowPadding: 12 },
}));
const trigger = $derived(hint().getTriggerProps());
</script>

<span
	role="presentation"
	class={css({ display: "inline-flex", verticalAlign: "middle" })}
	onpointerenter={(event) => {
		if (event.pointerType === "mouse" && !hint().open) {
			hovering = true;
			hint().setOpen(true);
		}
	}}
	onpointerleave={() => {
		if (hovering) hint().setOpen(false);
		hovering = false;
	}}
>
	<button
		{...trigger}
		type="button"
		aria-label={`Help with ${label}`}
		aria-controls={hint().open ? trigger["aria-controls"] : undefined}
		onclick={() => {
			hint().setOpen(hovering || !hint().open);
			hovering = false;
		}}
		class={css({
			display: "grid",
			placeItems: "center",
			padding: 0,
			inlineSize: "2rem",
			blockSize: "2rem",
			border: 0,
			borderRadius: "50%",
			background: "transparent",
			color: "muted",
			"&[aria-expanded=true]": { color: "accent", background: "accentSurface" },
		})}
	>
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.7"
			aria-hidden="true"
		>
			<circle cx="12" cy="12" r="9" />
			<path d="M12 11v6M12 7v2" />
		</svg>
	</button>
	{#if hint().open}
		<span {...hint().getPositionerProps()}>
			<span
				{...hint().getContentProps()}
				role="dialog"
				aria-label={label}
				class={css({
					display: "block",
					width: "min(17rem, 100vw - 2rem)",
					padding: "0.75rem",
					borderRadius: "10px",
					border: "1px solid {colors.border}",
					background: "surface",
					boxShadow: "0 5px 22px rgb(10 16 28 / 0.2)",
					color: "ink",
					fontSize: "0.875rem",
					fontWeight: 400,
					zIndex: 10,
				})}
			>
				{@render children()}
			</span>
		</span>
	{/if}
</span>
