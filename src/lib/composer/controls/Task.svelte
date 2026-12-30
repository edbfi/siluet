<script lang="ts">
import Select from "#lib/components/Select.svelte";
import { control as controlStyle } from "#lib/styles/controls.ts";
import { getComposer } from "../composer.svelte.ts";
import type { ControlProps } from "./props.ts";

let { id, field, value, onchange, describedBy, invalid }: ControlProps<"task"> = $props();
const composer = getComposer();
const jobs = $derived(composer.earlierJobs);
</script>

{#if jobs.length}
	<Select
		aria-label={`Earlier job for ${field.label}`}
		value={jobs.some(({ task }) => task === value) ? value : ""}
		onchange={({ currentTarget }) => onchange(currentTarget.value || undefined)}
	>
		<option value="">Choose an earlier job</option>
		{#each jobs as job (job.task)}
			<option value={job.task}>{job.title}</option>
		{/each}
	</Select>
{/if}
<input
	class={controlStyle}
	{id}
	type="text"
	autocomplete="off"
	spellcheck="false"
	placeholder="Task ID"
	value={value ?? ""}
	aria-describedby={describedBy}
	aria-invalid={invalid}
	oninput={({ currentTarget }) => onchange(currentTarget.value || undefined)}
>
