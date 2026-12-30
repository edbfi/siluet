<script lang="ts">
import { startValues, type Values } from "#lib/core/form/request.ts";
import { css } from "#styled-system/css";
import Fields from "../Fields.svelte";
import { unlistedIn } from "../values.ts";
import type { ControlProps } from "./props.ts";

let { field, path, value, onchange }: ControlProps<"group"> = $props();

const group = $derived((value ?? {}) as Values);

/** The first change also sets what the group requires. An emptied group is not sent. */
function change(values: Values) {
	const next = value === undefined ? { ...startValues(field.control.fields), ...values } : values;
	onchange(field.required || Object.keys(next).length ? next : undefined);
}
</script>

<div class={css({ borderBlockStart: "1px solid {colors.line}", paddingBlockStart: "0.75rem" })}>
	<Fields
		fields={field.control.fields}
		{path}
		values={group}
		unlisted={unlistedIn(group, field.control.fields)}
		onchange={change}
	/>
</div>
