<script module lang="ts">
import {
	requestControl,
	requestField,
	requestLabel,
} from "#lib/components/studio/request-styles.ts";
import * as style from "#lib/components/studio/review-styles.ts";

export { frameLink };
</script>

<script lang="ts">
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

{#snippet frameLink(
	role: string,
	values: Record<string, string>,
	labels: Readonly<Record<string, string>>,
	hints: Readonly<Record<string, string>>,
	errors: Partial<Record<string, string>>,
)}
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
{/snippet}

{#each roles as role (role)}
	{@render frameLink(role, values, labels, hints, errors)}
{/each}
<p class={style.note}>{note}</p>
