<script lang="ts">
import { type ModelGroup, modelOption } from "#lib/shared/media-catalog/picker-row.ts";
import { requestControl } from "../studio/request-styles.ts";

let {
	video = false,
	groups,
	value,
	disabled,
	onchange,
	id,
	described,
}: {
	video?: boolean;
	groups: readonly ModelGroup[];
	value: string;
	disabled: boolean;
	onchange: (value: string) => void;
	id: string;
	described?: string;
} = $props();
</script>
<select
	class={requestControl}
	{id}
	aria-describedby={described}
	{value}
	{disabled}
	onchange={(event) => onchange(event.currentTarget.value)}
>
	{#each groups as group (group.label)}
		<optgroup label={group.label}>
			{#each group.routes.map((row) => modelOption(row, video)) as route (route.id)}
				<option value={route.id} disabled={!!route.reason}>
					{route.label}{route.reason ? ` (${route.reason})` : ""}
				</option>
			{/each}
		</optgroup>
	{/each}
</select>
