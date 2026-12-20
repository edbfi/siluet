<script module lang="ts">
import {
	type ReleasedImageOperation,
	releasedImageOperations,
} from "#lib/shared/media-catalog/registry.ts";

export function operationChoices(
	model: ReleasedImageOperation["modelId"],
	provider: ReleasedImageOperation["key"]["provider"],
) {
	return releasedImageOperations
		.filter((entry) => entry.modelId === model && entry.key.provider === provider)
		.map(({ mode, label }) => ({ value: mode, label }));
}

export function ratioChoices<Ratio extends string>(
	ratios: readonly Ratio[],
	defaultLabel?: string,
) {
	const choices = ratios.map((value) => ({ value, label: value }));
	return defaultLabel ? [{ value: "" as const, label: defaultLabel }, ...choices] : choices;
}
</script>

<script lang="ts" generics="Value extends string">
import { requestControl, requestField, requestLabel } from "../studio/request-styles.ts";

const controlId = $props.id();
let {
	id = controlId,
	label,
	value,
	choices,
	onchange,
	compact = true,
}: {
	id?: string;
	label: string;
	value: Value;
	choices: readonly { value: Value; label: string; disabled?: boolean }[];
	onchange: (value: Value) => void;
	compact?: boolean;
} = $props();

function select(event: Event & { currentTarget: HTMLSelectElement }) {
	const choice = choices.find((choice) => choice.value === event.currentTarget.value);
	if (choice && !choice.disabled) onchange(choice.value);
}
</script>

<div class={[requestField, compact && requestLabel]}>
	<label class={requestLabel} for={id}>{label}</label>
	<select class={requestControl} {id} {value} onchange={select}>
		{#each choices as choice (choice.value)}
			<option value={choice.value} disabled={choice.disabled}>{choice.label}</option>
		{/each}
	</select>
</div>
