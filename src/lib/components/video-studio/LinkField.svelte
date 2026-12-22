<script lang="ts">
import {
	requestControl,
	requestField,
	requestLabel,
} from "#lib/components/studio/request-styles.ts";
import * as style from "#lib/components/studio/review-styles.ts";

// One public media link. Siluet never opens it. The help sits under the field unless the caller
// renders its own element with `helpId`.
let {
	id,
	label,
	value = $bindable(),
	helpId,
	help,
	describedBy = helpId,
	invalid,
	required = true,
	oninput,
}: {
	id?: string;
	label: string;
	value: string;
	helpId: string;
	help?: string;
	describedBy?: string;
	invalid: boolean;
	required?: boolean;
	oninput?: () => void;
} = $props();
</script>

<label class={requestField}
	><span class={requestLabel}>{label}</span>
	<input
		{id}
		type="text"
		inputmode="url"
		autocomplete="off"
		spellcheck="false"
		class={requestControl}
		{required}
		bind:value
		{oninput}
		aria-describedby={describedBy}
		aria-invalid={invalid}
	></label
>
{#if help !== undefined}
	<p class={style.note} id={helpId}>{help}</p>
{/if}
