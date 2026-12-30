<script lang="ts">
import Select from "#lib/components/Select.svelte";
import { shows } from "#lib/core/form/fields.ts";
import FieldRow from "../FieldRow.svelte";
import type { ControlProps } from "./props.ts";

let { field, path, value, onchange }: ControlProps<"forms"> = $props();

const forms = $derived(field.control.forms);
let chosen = $state(0);
/** A set value decides the form. The choice counts only while the field is empty. */
const current = $derived(
	value === undefined || shows(forms[chosen] ?? field, value)
		? chosen
		: Math.max(
				forms.findIndex((form) => shows(form, value)),
				0,
			),
);
const form = $derived(forms[current]);
</script>

<Select
	aria-label={`Form of ${field.label}`}
	value={String(current)}
	onchange={({ currentTarget }) => {
		chosen = Number(currentTarget.value);
		onchange(undefined);
	}}
>
	{#each forms as option, at (at)}
		<option value={String(at)}>{option.label}</option>
	{/each}
</Select>
{#if form}
	{#key current}
		<FieldRow
			field={{ ...form, help: undefined, fallback: field.fallback }}
			{path}
			{value}
			{onchange}
		/>
	{/key}
{/if}
