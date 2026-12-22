<script module lang="ts">
import * as style from "#lib/components/studio/review-styles.ts";
import LinkField from "./LinkField.svelte";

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
	<LinkField
		label={labels[role]}
		bind:value={values[role]}
		helpId={`${role}-help`}
		help={(values[role] && errors[role]) || hints[role]}
		invalid={!!errors[role] && !!values[role]}
	/>
{/snippet}

{#each roles as role (role)}
	{@render frameLink(role, values, labels, hints, errors)}
{/each}
<p class={style.note}>{note}</p>
