<script lang="ts">
import type { Component } from "svelte";
import { type Control, type Field, shows } from "#lib/core/form/fields.ts";
import type { Value } from "#lib/core/form/request.ts";
import type { Path } from "#lib/core/json.ts";
import { modelKey } from "#lib/core/model.ts";
import { caution, headingAction, label } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { getComposer } from "./composer.svelte.ts";
import Choice from "./controls/Choice.svelte";
import Forms from "./controls/Forms.svelte";
import Group from "./controls/Group.svelte";
import JsonText from "./controls/JsonText.svelte";
import List from "./controls/List.svelte";
import LongText from "./controls/LongText.svelte";
import Media from "./controls/Media.svelte";
import NumberInput from "./controls/NumberInput.svelte";
import type { ControlProps } from "./controls/props.ts";
import Switch from "./controls/Switch.svelte";
import Task from "./controls/Task.svelte";
import Text from "./controls/Text.svelte";
import Help from "./Help.svelte";
import PromptEnhancer from "./PromptEnhancer.svelte";

let {
	field,
	path,
	value,
	onchange,
}: { field: Field; path: Path; value: Value; onchange: (value: Value) => void } = $props();

const composer = getComposer();
const id = $props.id();
const controls = {
	choice: Choice,
	text: Text,
	number: NumberInput,
	switch: Switch,
	media: Media,
	task: Task,
	list: List,
	group: Group,
	forms: Forms,
	json: JsonText,
} as Record<Control["kind"], Component<ControlProps>>;
const longText = LongText as Component<ControlProps>;

const kind = $derived(field.control.kind);
/** These show their own problems and are cleared from the inside. */
const nested = $derived(kind === "list" || kind === "group" || kind === "forms");
/** Edited JSON can hold a value that this control cannot display. */
const displayed = $derived(value === undefined || shows(field, value));
/** Help comes first where the control can be longer than the screen. */
const leads = $derived(displayed && (kind === "list" || kind === "group"));
const Input = $derived.by(() => {
	if (!displayed) return controls.json;
	return field.control.kind === "text" && field.control.long ? longText : controls[kind];
});
const single = $derived(!displayed || !(nested || kind === "media"));
const issues = $derived(
	value === undefined || (displayed && kind === "forms")
		? []
		: composer.issuesAt(path, !displayed || !nested),
);
/** Text, numbers and choices are emptied in place. */
const clearable = $derived(
	value !== undefined &&
		(!displayed || kind === "switch" || kind === "list" || (kind === "group" && !field.required)),
);
const range = $derived(
	field.control.kind === "number" &&
		field.control.min !== undefined &&
		field.control.max !== undefined
		? `${field.control.min} to ${field.control.max}`
		: "",
);
const help = $derived(composer.helpText(field.help, field.label, path));
const describedBy = $derived(
	[help && `${id}-help`, issues.length && `${id}-issues`].filter(Boolean).join(" ") || undefined,
);
</script>

{#snippet heading()}
	<span
		class={css({
			display: "flex",
			flexWrap: "wrap",
			alignItems: "baseline",
			justifyContent: "space-between",
			gap: "0 0.5rem",
		})}
	>
		{#if single}
			<label class={label} id={`${id}-label`} for={id}
				>{path.length === 1 && field.name === "n" && field.label === "Count"
					? "Count per job"
					: field.label}</label
			>
		{:else}
			<span class={label} id={`${id}-label`}>{field.label}</span>
		{/if}
		{#if clearable}
			<button
				type="button"
				class={headingAction}
				aria-label={`Clear ${field.label}`}
				onclick={() => onchange(undefined)}
			>
				Clear
			</button>
		{:else if field.required && value === undefined}
			<span class={css({ color: "muted", fontSize: "0.8rem" })}>Required</span>
		{:else if range}
			<span class={css({ color: "muted", fontSize: "0.8rem" })}>{range}</span>
		{/if}
	</span>
{/snippet}

{#snippet original()}
	<Input
		{id}
		{field}
		{path}
		{value}
		{onchange}
		describedBy={single ? describedBy : undefined}
		invalid={issues.length > 0}
	/>
{/snippet}

<div
	data-field={JSON.stringify(path)}
	class={css({
		display: "grid",
		gridTemplateColumns: "minmax(0, 1fr)",
		overflowWrap: "anywhere",
		alignContent: "start",
		gap: "0.35rem",
		minWidth: 0,
	})}
	{...single
		? {}
		: { role: "group", "aria-labelledby": `${id}-label`, "aria-describedby": describedBy }}
>
	{#if Input === longText &&
		field.name === "prompt" &&
		path.length === 1 &&
		composer.spec &&
		composer.enhancer}
		{#key modelKey(composer.spec)}
			<PromptEnhancer
				{original}
				{heading}
				{id}
				output={composer.spec.output}
				config={composer.enhancer}
				prompt={typeof value === "string" ? value : ""}
				{onchange}
			/>
		{/key}
	{:else}
		{@render heading()}
		{#if help && leads}
			<Help id={`${id}-help`} text={help} about={field.label} />
		{/if}
		{@render original()}
	{/if}
	{#if issues.length}
		<p class={caution} id={`${id}-issues`}>
			{field.label}
			{issues.join(", ")}.
		</p>
	{/if}
	{#if help && !leads}
		<Help id={`${id}-help`} text={help} about={field.label} />
	{/if}
</div>
