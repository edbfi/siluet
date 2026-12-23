<script lang="ts">
import type { Snippet } from "svelte";
import { css } from "#styled-system/css";
import { requestLabel } from "../studio/request-styles.ts";

let { title, children }: { title: string; children: Snippet } = $props();
</script>

<details class={css({ minWidth: 0, borderTop: "1px solid {colors.line}" })}>
	<summary
		class={[
			requestLabel,
			css({
				width: "fit-content",
				minHeight: "44px",
				padding: "0.75rem 0",
				cursor: "pointer",
				"&::marker": { color: "accent" },
			}),
		]}
	>
		{title}
	</summary>
	{@render children()}
</details>
