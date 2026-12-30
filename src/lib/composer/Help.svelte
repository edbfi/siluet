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
let open = $state(false);
const lead = $derived(leadOf(text));
/** Even one sentence can be longer than three lines of a narrow field. */
const clamped = $derived(!open && lead.length > 160);
const folds = $derived(lead !== text || lead.length > 160);
</script>

<div class={css({ display: "grid", justifyItems: "start", maxWidth: "70ch" })}>
	<p {id} class={[note, css({ whiteSpace: "pre-line" }), clamped && css({ lineClamp: 3 })]}>
		{open ? text : lead}
	</p>
	{#if folds}
		<button
			type="button"
			class={quietAction}
			aria-expanded={open}
			aria-controls={id}
			aria-label={`${open ? "Show less" : "Show more"} about ${about}`}
			onclick={() => (open = !open)}
		>
			{open ? "Show less" : "Show more"}
		</button>
	{/if}
</div>
