<script lang="ts">
import * as style from "#lib/components/image-studio/image-review-styles.ts";
import {
	requestControl,
	requestField,
	requestLabel,
} from "#lib/components/image-studio/request-styles.ts";

// One public URL field per frame role. Each provider's composer passes its own labels, hints and
// framing note, so Poyo.ai frames never borrow ToAPIs' copy (G8).
let {
	roles,
	values = $bindable(),
	errors,
	labels,
	hints,
	note,
}: {
	roles: readonly string[];
	values: Record<string, string>;
	errors: Partial<Record<string, string>>;
	labels: Readonly<Record<string, string>>;
	hints: Readonly<Record<string, string>>;
	note: string;
} = $props();
</script>

{#each roles as role (role)}
	<label class={requestField}
		><span class={requestLabel}>{labels[role]}</span>
		<input
			type="text"
			inputmode="url"
			autocomplete="off"
			spellcheck="false"
			class={requestControl}
			required
			bind:value={values[role]}
			aria-describedby={`${role}-help`}
			aria-invalid={!!errors[role] && !!values[role]}
		></label
	>
	<p class={style.note} id={`${role}-help`}>
		{(values[role] && errors[role]) || hints[role]}
	</p>
{/each}
<p class={style.note}>{note}</p>
