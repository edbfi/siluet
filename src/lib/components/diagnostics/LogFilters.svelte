<script lang="ts">
import { categories, levels } from "#lib/shared/diagnostics/event.ts";
import type { LogFilters, LogView } from "#lib/shared/diagnostics/log.ts";
import { providerNames } from "#lib/shared/settings/categories.ts";

let { filters, errors }: { filters: LogFilters; errors: LogView["errors"] } = $props();
const labels: Record<string, string> = { warn: "Warning", ...providerNames };
const fields = [
	{ name: "level", label: "Minimum level", options: levels },
	{ name: "category", label: "Category", options: categories },
	{ name: "provider", label: "Provider", options: ["poyo", "toapis"] as const },
	{ name: "job", label: "Job ID", type: "text" },
	{ name: "from", label: "From (UTC)", type: "datetime-local" },
	{ name: "to", label: "To (UTC)", type: "datetime-local" },
] as const;
function attributes(name: keyof LogFilters, id: string) {
	return {
		id,
		name,
		"aria-invalid": Boolean(errors[name]),
		"aria-describedby": errors[name] ? `${id}-error` : undefined,
	};
}
</script>

<form
	class="diagnostic-log__filters"
	aria-label="Filter diagnostic events"
	method="GET"
	action="/settings/diagnostics"
>
	{#each fields as field (field.name)}
		{@const { name, label } = field}
		{@const id = `diagnostic-filter-${name}`}
		<div class="settings__para">
			<label for={id}>{label}</label>
			{#if "options" in field}
				<select {...attributes(name, id)} value={filters[name] ?? ""}>
					<option value="">All</option>
					{#each field.options as option (option)}
						<option value={option}>
							{labels[option] ?? option[0].toUpperCase() + option.slice(1)}
						</option>
					{/each}
				</select>
			{:else}
				<input
					{...attributes(name, id)}
					type={field.type}
					value={filters[name] ?? ""}
					step={field.type === "datetime-local" ? "any" : undefined}
					maxlength={name === "job" ? 36 : undefined}
					autocomplete="off"
					spellcheck="false"
				>
			{/if}
			{#if errors[name]}
				<p class="settings__alert" id="{id}-error">{errors[name]}</p>
			{/if}
		</div>
	{/each}
	<button class="studio-button--appearance_secondary settings__action" type="submit">
		Apply filters
	</button>
</form>
