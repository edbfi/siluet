<script lang="ts">
import { useNumberInput } from "@ark-ui/svelte/number-input";
import type { QueueField } from "#lib/shared/media-catalog/queue-row.ts";
import { commaAsPoint, keepSelection } from "./image-count-input.ts";
import {
	imagesControl,
	imagesStep,
	requestControl,
	requestError,
	requestField,
	requestHelp,
	requestLabel,
} from "./request-styles.ts";

let {
	id,
	field,
	imagesTotal,
	value,
	error,
	onValueChange,
}: {
	id: string;
	field: QueueField;
	imagesTotal?: number;
	value: string;
	error?: string;
	onValueChange: (details: { value: string; valueAsNumber: number }) => void;
} = $props();

const machineId = $props.id();
const control = useNumberInput(() => ({
	id: machineId,
	ids: { input: id, label: `${id}-label` },
	min: field.min,
	max: field.max,
	step: 1,
	value,
	formatOptions: { useGrouping: false },
	invalid: !!error,
	onValueChange,
}));
</script>
<div {...control().getRootProps()} class={requestField}>
	<label {...control().getLabelProps()} for={id} class={requestLabel}
		>{field.wire === "max_images" ? "Maximum images" : "Images"}</label
	>
	<div {...control().getControlProps()} class={imagesControl}>
		<button
			{...control().getDecrementTriggerProps()}
			type="button"
			class={imagesStep}
			aria-label="Fewer images"
		>
			−
		</button>
		<input
			{...control().getInputProps()}
			class={requestControl}
			aria-describedby={`${id}-help`}
			onbeforeinputcapture={commaAsPoint}
			onblurcapture={keepSelection}
		>
		<button
			{...control().getIncrementTriggerProps()}
			type="button"
			class={imagesStep}
			aria-label="More images"
		>
			+
		</button>
	</div>
	{#if error}
		<p class={requestError} role="status" id={`${id}-help`}>
			{error}
		</p>
	{:else}
		<p class={requestHelp} id={`${id}-help`}>
			{#if field.wire === "max_images"}
				2–15 including the base. The provider may return fewer images.
			{:else}
				{field.min}–{field.max}{imagesTotal
					? `, and at most ${imagesTotal} references and images together`
					: ""}. Two or more save together as one Gallery set.
			{/if}
		</p>
	{/if}
</div>
