<script lang="ts">
import { note, quietAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";

let { id, text }: { id?: string; text: string } = $props();
let open = $state(false);
/** Text that fits on two lines of a narrow field has nothing to unfold. */
const long = $derived(text.length > 110 || text.includes("\n"));
</script>

<div class={css({ display: "grid", justifyItems: "start", maxWidth: "70ch" })}>
	<p {id} class={[note, long && !open ? css({ lineClamp: 2 }) : css({ whiteSpace: "pre-line" })]}>
		{text}
	</p>
	{#if long}
		<button
			type="button"
			class={quietAction}
			aria-expanded={open}
			aria-controls={id}
			onclick={() => (open = !open)}
		>
			{open ? "Show less" : "Show all"}
		</button>
	{/if}
</div>
