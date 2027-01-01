<script lang="ts">
import Icon from "#lib/components/Icon.svelte";
import type { MediaKind } from "#lib/core/form/media.ts";
import { sentence } from "#lib/core/form/names.ts";
import { label, note, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import type { Capability } from "./capabilities.ts";

let {
	inputs,
	roles,
	filters = $bindable(),
	count,
}: {
	inputs: MediaKind[];
	roles: Capability[];
	filters: Capability[];
	count: number;
} = $props();

const choices = css({
	display: "flex",
	flexWrap: "wrap",
	gap: "0 1rem",
	minWidth: 0,
	padding: 0,
	margin: 0,
	border: 0,
	"& legend": { padding: 0, color: "muted" },
	"& label": {
		display: "inline-flex",
		gap: "0.35rem",
		alignItems: "center",
		minHeight: "44px",
		fontSize: "0.85rem",
		cursor: "pointer",
		_hover: { color: "accent" },
	},
	"& input": { margin: 0, width: "1rem", height: "1rem", cursor: "pointer" },
	"& svg": { width: "1rem", height: "1rem", color: "muted" },
});
</script>

<div data-model-filters class={css({ display: "grid", gap: "0.25rem", minWidth: 0 })}>
	{#if inputs.length}
		<fieldset class={choices}>
			<legend class={label}>Inputs</legend>
			{#each inputs as kind (kind)}
				<label>
					<input type="checkbox" value={kind} bind:group={filters}>
					<Icon name={kind} /> {sentence([kind])}
				</label>
			{/each}
		</fieldset>
	{/if}
	{#if roles.length}
		<fieldset class={choices}>
			<legend class={label}>Operations and roles</legend>
			{#each roles as role (role)}
				<label><input type="checkbox" value={role} bind:group={filters}> {role}</label>
			{/each}
		</fieldset>
	{/if}
	<div
		class={css({
			display: "flex",
			justifyContent: "space-between",
			alignItems: "center",
			gap: "1rem",
		})}
	>
		<p class={note} role="status">
			{#if !filters.length}
				Only documented inputs and roles are listed.
			{:else if !count}
				No matching models.
			{:else}
				{count} {count === 1 ? "model matches" : "models match"}.
			{/if}
		</p>
		<button
			type="button"
			class={textAction}
			disabled={!filters.length}
			onclick={() => (filters = [])}
		>
			Clear filters
		</button>
	</div>
</div>
