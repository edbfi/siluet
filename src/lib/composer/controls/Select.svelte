<script lang="ts">
import type { Snippet } from "svelte";
import type { HTMLSelectAttributes } from "svelte/elements";
import { css } from "#styled-system/css";
import Icon from "../Icon.svelte";
import { controlBase } from "../styles.ts";

let {
	unset = false,
	children,
	...attributes
}: HTMLSelectAttributes & {
	/** Shows the text as a hint, because nothing is sent. */
	unset?: boolean;
	children: Snippet;
} = $props();
</script>

<div class={css({ position: "relative", display: "grid" })}>
	<select
		{...attributes}
		class={css(
			controlBase,
			{ appearance: "none", paddingInlineEnd: "2.5rem", textOverflow: "ellipsis" },
			unset && { color: "muted" },
			{ "& option": { color: "ink", background: "surface" } },
		)}
	>
		{@render children()}
	</select>
	<span
		class={css({
			position: "absolute",
			insetBlock: 0,
			insetInlineEnd: "0.75rem",
			display: "grid",
			placeItems: "center",
			color: "muted",
			pointerEvents: "none",
		})}
	>
		<Icon name="open" />
	</span>
</div>
