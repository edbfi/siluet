<script lang="ts">
import { tick } from "svelte";
import { type DerivedDraft, fieldLabel } from "#lib/shared/image-studio/derived.ts";
import {
	orderSentence,
	referenceLimitSentence,
	refusedValues,
} from "#lib/shared/image-studio/derived-review.ts";
import type { SeedreamReference } from "#lib/shared/image-studio/references.ts";
import type { QueueField, QueueOperation, QueueRow } from "#lib/shared/media-catalog/queue-row.ts";
import { css } from "#styled-system/css";
import { type ReferenceDraft, referenceLabel } from "./draft-context.ts";
import ImagePrompt from "./ImagePrompt.svelte";
import ImageReferenceSlot from "./ImageReferenceSlot.svelte";
import type { LocalCopies } from "./local-copy.svelte.ts";
import {
	requestControl,
	requestError,
	requestField,
	requestFields,
	requestFieldset,
	requestHelp,
	requestLabel,
	requestLegend,
	requestLink,
} from "./request-styles.ts";

let {
	draft = $bindable(),
	sources = $bindable(),
	referenceDraft = $bindable(),
	previewIndex = $bindable(),
	row,
	operations,
	onOperation,
	connected,
	localCopies,
	duplicateWarning,
	focusPreview,
	errors = {},
}: {
	draft: DerivedDraft;
	/** The edit's references as chosen: public URLs and attached files, in order. */
	sources: SeedreamReference[];
	referenceDraft: ReferenceDraft;
	previewIndex: number;
	row: QueueRow;
	/** The model's Queue-eligible operations; a choice appears when it has more than one. */
	operations: readonly QueueOperation[];
	onOperation: (operation: QueueOperation) => void;
	connected: boolean;
	localCopies: LocalCopies;
	duplicateWarning: string | null;
	focusPreview: () => void;
	errors?: Partial<Record<string, string>>;
} = $props();
const id = $props.id();
const operationNames: Record<QueueOperation, string> = {
	"text-to-image": "Create image",
	"reference-image-edit": "Edit with references",
	"image-background-removal": "Remove background",
};
// A value the row's combinations refuse beside the current choices is offered but disabled.
const refused = $derived(refusedValues(row, draft.options));
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const valueLabel = (field: QueueField, value: unknown) =>
	field.wire === "output_format" ? String(value).toUpperCase() : String(value);
const hint = $derived(
	`${row.prompt.min.toLocaleString("en-US")}–${row.prompt.max.toLocaleString("en-US")} characters`,
);
const references = $derived(row.references);
const preparation = $derived(localCopies.cleaned ? "cleans" : "checks and sends unchanged");
let selectionStatus = $state("");

function choose(field: QueueField, text: string) {
	const value = field.values?.find((offered) => String(offered) === text);
	if (value !== undefined) draft.options = { ...draft.options, [field.wire]: value };
}
// An empty seed is left out of the request; anything else is checked as a whole number.
function enter(field: QueueField, text: string) {
	const { [field.wire]: _previous, ...rest } = draft.options;
	const trimmed = text.trim();
	draft.options =
		trimmed === ""
			? rest
			: { ...rest, [field.wire]: /^-?\d+$/.test(trimmed) ? Number(trimmed) : trimmed };
}

// Reference slots follow the row's own maximum, with one empty slot until it is reached.
function reserveIdentity() {
	return referenceDraft.nextIdentity++;
}
function keepEmptySlot() {
	const slots = referenceDraft.slots;
	if (references && slots.length === sources.length && slots.length < references.max) {
		const identity = reserveIdentity();
		slots.push({ key: identity, identity, privateName: "" });
	}
}
function setReference(
	index: number,
	reference: SeedreamReference,
	privateName = "",
	replacementIdentity?: number,
) {
	const slot = referenceDraft.slots[index];
	if (sources[index]) slot.identity = replacementIdentity ?? reserveIdentity();
	slot.privateName = privateName;
	sources[index] = reference;
	keepEmptySlot();
	previewIndex = index;
	selectionStatus = "";
}
async function removeReference(index: number) {
	sources.splice(index, 1);
	referenceDraft.slots.splice(index, 1);
	keepEmptySlot();
	selectionStatus = "";
	if (previewIndex === index) previewIndex = Math.min(index, Math.max(0, sources.length - 1));
	else if (previewIndex > index) previewIndex--;
	const nextSlot = referenceDraft.slots[index];
	await tick();
	document.getElementById(`${id}-reference-${nextSlot.key}`)?.focus({ preventScroll: true });
}
async function moveReference(index: number, offset: -1 | 1) {
	const destination = index + offset;
	const reference = sources[index];
	if (!reference || !sources[destination]) return;
	const slot = referenceDraft.slots[index];
	sources.splice(index, 1);
	sources.splice(destination, 0, reference);
	referenceDraft.slots.splice(index, 1);
	referenceDraft.slots.splice(destination, 0, slot);
	if (previewIndex === index) previewIndex = destination;
	else if (previewIndex === destination) previewIndex = index;
	selectionStatus = `Reference ${referenceLabel(slot.identity)} moved to position ${destination + 1} of ${sources.length}.`;
	await tick();
	const fileId = `${id}-reference-${slot.key}`;
	const up = document.getElementById(`${fileId}-up`) as HTMLButtonElement | null;
	const down = document.getElementById(`${fileId}-down`) as HTMLButtonElement | null;
	const [preferred, alternate] = offset === -1 ? [up, down] : [down, up];
	const focus =
		preferred && !preferred.disabled ? preferred : (alternate ?? document.getElementById(fileId));
	focus?.focus();
}
async function showReference(index: number) {
	previewIndex = index;
	await tick();
	focusPreview();
}
</script>
<div class={requestFields}>
	<div class={requestField}>
		<span class={requestLabel}>API provider</span>
		{#if connected}
			<span>Poyo.ai</span>
		{:else}
			<a
				class={css(requestLink, {
					display: "inline-flex",
					alignItems: "center",
					width: "fit-content",
					minHeight: "44px",
				})}
				href="/settings/providers"
				>Connect Poyo.ai in Settings</a
			>
		{/if}
	</div>
	{#if operations.length > 1}
		<div class={[requestField, requestLabel]}>
			<label for={`${id}-operation`}>Operation</label>
			<select
				class={requestControl}
				id={`${id}-operation`}
				value={row.key.operation}
				onchange={(event) => onOperation(event.currentTarget.value as QueueOperation)}
			>
				{#each operations as operation (operation)}
					<option value={operation}>{operationNames[operation]}</option>
				{/each}
			</select>
		</div>
	{:else}
		<div class={requestField}>
			<span class={requestLabel}>Operation</span>
			<span>{operationNames[row.key.operation]}</span>
		</div>
	{/if}
</div>
{#if references}
	<fieldset class={requestFieldset} aria-describedby={`${id}-reference-help`}>
		<legend class={requestLegend}>Reference images</legend>
		<p class={requestHelp} id={`${id}-reference-help`}>
			Queue supports
			{references.min === references.max ? references.max : `${references.min}–${references.max}`}
			{references.max === 1 ? "reference" : "references in order"}: public image URLs or local JPEG
			and PNG files that Siluet {preparation} before upload. {referenceLimitSentence(references)}
			{orderSentence(references)}
		</p>
		{#if duplicateWarning}
			<p class={requestError} role="status">{duplicateWarning}</p>
		{:else if errors.references}
			<p class={requestError} role="status">{errors.references}</p>
		{/if}
		{#each referenceDraft.slots as slot, index (slot.key)}
			<ImageReferenceSlot
				provider="poyo"
				{index}
				{slot}
				fileId={`${id}-reference-${slot.key}`}
				helpId={`${id}-reference-help`}
				reference={sources[index]}
				localCopy={localCopies.forSlot(slot.key)}
				canMoveDown={index < sources.length - 1}
				{reserveIdentity}
				onSelect={(reference, privateName, replacementIdentity) =>
					setReference(index, reference, privateName, replacementIdentity)}
				onRename={(name) => (slot.privateName = name)}
				onMove={(offset) => moveReference(index, offset)}
				onRemove={() => removeReference(index)}
				onPreview={() => showReference(index)}
			/>
		{/each}
	</fieldset>
	<p class={[requestHelp, css({ _empty: { position: "absolute" } })]} role="status">
		{selectionStatus}
	</p>
{/if}
<ImagePrompt
	bind:prompt={draft.prompt}
	operation={references ? "edit" : "generate"}
	error={errors.prompt}
	{hint}
/>
{#if !row.prompt.documented}
	<p class={requestHelp}>
		Poyo.ai documents no prompt limit for this model, so Siluet keeps its own
		{row.prompt.max.toLocaleString("en-US")}-character limit.
	</p>
{/if}
{#if row.fields.length}
	<div class={requestFields} data-derived-fields>
		{#each row.fields as field (field.wire)}
			{#if field.kind === "enum"}
				<div class={[requestField, requestLabel]}>
					<label for={`${id}-${field.wire}`}>{sentence(fieldLabel(field.wire))}</label>
					<select
						class={requestControl}
						id={`${id}-${field.wire}`}
						value={String(draft.options[field.wire] ?? "")}
						aria-invalid={!!errors[field.wire]}
						onchange={(event) => choose(field, event.currentTarget.value)}
					>
						{#each field.values ?? [] as value (String(value))}
							<option value={String(value)} disabled={refused[field.wire]?.includes(value)}>
								{valueLabel(field, value)}
							</option>
						{/each}
					</select>
					{#if errors[field.wire]}
						<p class={requestError} role="status">{errors[field.wire]}</p>
					{/if}
				</div>
			{:else if field.kind === "boolean"}
				<label
					class={[
						requestLabel,
						css({ display: "flex", alignItems: "center", gap: "0.5rem", minHeight: "44px" }),
					]}
					><input
						class={css({ accentColor: "accent" })}
						type="checkbox"
						checked={draft.options[field.wire] === true}
						onchange={(event) =>
							(draft.options = { ...draft.options, [field.wire]: event.currentTarget.checked })}
					>
					{sentence(fieldLabel(field.wire))}</label
				>
			{:else}
				<div class={[requestField, requestLabel]}>
					<label for={`${id}-${field.wire}`}
						>{sentence(fieldLabel(field.wire))}{field.optional ? " (optional)" : ""}</label
					>
					<input
						class={requestControl}
						id={`${id}-${field.wire}`}
						inputmode="numeric"
						autocomplete="off"
						value={String(draft.options[field.wire] ?? "")}
						aria-invalid={!!errors[field.wire]}
						oninput={(event) => enter(field, event.currentTarget.value)}
					>
					{#if errors[field.wire]}
						<p class={requestError} role="status">{errors[field.wire]}</p>
					{:else if field.optional}
						<p class={requestHelp}>Leave it empty for a random seed.</p>
					{/if}
				</div>
			{/if}
		{/each}
	</div>
{/if}
