<script lang="ts">
import Select from "#lib/components/Select.svelte";
import type { ControlProps } from "./props.ts";

let { id, field, value, onchange, describedBy, invalid }: ControlProps<"choice"> = $props();

const listed = $derived(field.control.options);
/** Edited JSON can hold a value that is not listed. */
const options = $derived(
	value === undefined || listed.includes(value as never) ? listed : [...listed, value],
);
const unset = $derived(
	field.fallback !== undefined
		? `Default: ${field.fallback}`
		: field.required && value === undefined
			? "Choose…"
			: "Not set",
);
</script>

<Select
	unset={value === undefined}
	{id}
	value={value === undefined ? "" : String(options.indexOf(value as never))}
	aria-describedby={describedBy}
	aria-invalid={invalid}
	onchange={({ currentTarget }) =>
		onchange(currentTarget.value === "" ? undefined : options[Number(currentTarget.value)])}
>
	<option value="">{unset}</option>
	{#each options as option, at (at)}
		<option value={String(at)}>{option}</option>
	{/each}
</Select>
