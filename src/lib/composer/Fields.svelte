<script lang="ts">
import type { Snippet } from "svelte";
import type { Field } from "#lib/core/form/fields.ts";
import type { Values } from "#lib/core/form/request.ts";
import type { Path } from "#lib/core/json.ts";
import { note } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import FieldRow from "./FieldRow.svelte";
import { withEntry } from "./values.ts";

let {
	fields,
	path,
	values,
	unlisted = [],
	children,
	onchange,
}: {
	fields: Field[];
	/** Names in the request that have no field. Only edited JSON can add them. */
	unlisted?: string[];
	children?: Snippet;
	path: Path;
	values: Values;
	onchange: (values: Values) => void;
} = $props();

function spanOf({ control }: Field) {
	if (["list", "group", "forms", "json"].includes(control.kind))
		return css({ gridColumn: "1 / -1" });
	if (control.kind === "text" && control.long) return css({ gridColumn: "1 / -1" });
	if (control.kind === "media" || control.kind === "task")
		return control.kind === "media" && control.many && control.max > 1
			? css({ gridColumn: "1 / -1" })
			: css({ gridColumn: "1 / -1", "@container (min-width: 26rem)": { gridColumn: "span 2" } });
}
</script>

<div
	class={css({
		display: "grid",
		gridTemplateColumns: "repeat(auto-fill, minmax(min(8.5rem, 100%), 1fr))",
		"@container (min-width: 48rem)": {
			gridTemplateColumns: "repeat(auto-fill, minmax(12rem, 1fr))",
		},
		alignItems: "start",
		gap: "1rem 0.85rem",
	})}
>
	{#each fields as field (field.name)}
		<div class={[css({ minWidth: 0 }), spanOf(field)]}>
			<FieldRow
				{field}
				path={[...path, field.name]}
				value={values[field.name]}
				onchange={(value) => onchange(withEntry(values, field.name, value))}
			/>
		</div>
	{/each}
	{@render children?.()}
</div>
{#if unlisted.length}
	<p class={note}>Also sent, from the edited JSON: {unlisted.join(", ")}</p>
{/if}
