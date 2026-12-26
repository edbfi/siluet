<script lang="ts">
import { caution, controlBase } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import type { ControlProps } from "./props.ts";

let { id, value, onchange, describedBy, invalid }: ControlProps = $props();

/** What the user typed, while it differs from the value. */
let edited = $state<{ text: string; broken: boolean }>();
const text = $derived(edited?.text ?? (value === undefined ? "" : JSON.stringify(value, null, 2)));

function read(text: string) {
	edited = { text, broken: false };
	if (!text.trim()) return onchange(undefined);
	try {
		onchange(JSON.parse(text));
	} catch {
		edited.broken = true;
	}
}
</script>

<textarea
	class={css(controlBase, {
		fontFamily: "ui-monospace, monospace",
		fontSize: "0.85rem",
		resize: "vertical",
		fieldSizing: "content",
		maxHeight: "20rem",
	})}
	{id}
	rows="3"
	spellcheck="false"
	placeholder="JSON"
	value={text}
	aria-describedby={describedBy}
	aria-invalid={invalid || edited?.broken}
	oninput={({ currentTarget }) => read(currentTarget.value)}
	onblur={() => {
		if (!edited?.broken) edited = undefined;
	}}
></textarea>
{#if edited?.broken}
	<p class={caution} role="status">
		This is not complete JSON. The last complete value stays in the request.
	</p>
{/if}
