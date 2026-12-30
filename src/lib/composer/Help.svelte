<script lang="ts">
import { leadOf } from "#lib/core/form/help.ts";
import { note, quietAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";

let {
	id,
	text,
	about,
}: {
	id: string;
	text: string;
	/** What the text explains, for the name of its button. */
	about: string;
} = $props();
/** The text that was unfolded. Another model can bring another one. */
let unfolded = $state<string>();
const open = $derived(unfolded === text);
const lead = $derived(leadOf(text));
</script>

<div class={css({ display: "grid", justifyItems: "start", maxWidth: "70ch" })}>
	<p {id} class={[note, css({ whiteSpace: "pre-line" })]}>
		{open ? text : lead}
	</p>
	{#if lead !== text}
		<button
			type="button"
			class={quietAction}
			aria-expanded={open}
			aria-controls={id}
			aria-label={`${open ? "Show less" : "Show more"} about ${about}`}
			onclick={() => (unfolded = open ? undefined : text)}
		>
			{open ? "Show less" : "Show more"}
		</button>
	{/if}
</div>
