<script lang="ts">
import { NumberInput } from "@ark-ui/svelte/number-input";
import { onMount, tick } from "svelte";
import { offersBriaGif } from "#lib/shared/image-studio/bria-gif.ts";
import type { ReferenceDraft } from "#lib/shared/image-studio/composer-draft.ts";
import {
	chooseOption,
	type DerivedDraft,
	derivedPromptLimit,
	fieldLabel,
	leftOutLine,
	linkLineFor,
	optionalHelp,
	ratioFor,
	resetAnnouncement,
	shapeField,
} from "#lib/shared/image-studio/derived.ts";
import {
	guidesCaveat,
	orderSentence,
	referenceLimitSentence,
	refusedValues,
} from "#lib/shared/image-studio/derived-review.ts";
import { isQwenWebpKey } from "#lib/shared/image-studio/local-webp.ts";
import type { SeedreamReference } from "#lib/shared/image-studio/references.ts";
import { refusedBy } from "#lib/shared/media-catalog/combination.ts";
import {
	canonicalSize,
	customSizeError,
	isCustomSizeMatch,
	typedRatioError,
} from "#lib/shared/media-catalog/custom-size.ts";
import { imageCountFor, imagesField } from "#lib/shared/media-catalog/image-counts.ts";
import { promptOptimizationWire } from "#lib/shared/media-catalog/prompt-optimization.ts";
import type {
	ImageQueueOperation,
	ImageQueueRow,
	QueueField,
} from "#lib/shared/media-catalog/queue-row.ts";
import type { RatioInput, RatioSource } from "#lib/shared/media-catalog/ratio-match.ts";
import { css } from "#styled-system/css";
import { RatioFollower } from "../media-catalog/ratio-follower.svelte.ts";
import ImagePrompt from "./ImagePrompt.svelte";
import ImageReferenceSlots from "./ImageReferenceSlots.svelte";
import type { LocalCopies } from "./local-copy.svelte.ts";
import {
	imagesControl,
	imagesStep,
	referenceAction,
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
	guideSources = $bindable([]),
	referenceDraft = $bindable(),
	previewIndex = $bindable(),
	ratioSource = $bindable("default"),
	row,
	operations,
	onOperation,
	onEdit,
	focusOperation = false,
	connected,
	localCopies,
	duplicateWarning,
	focusPreview,
	errors = {},
}: {
	draft: DerivedDraft;
	/** The edit's references as chosen: public URLs and attached files, in order. */
	sources: SeedreamReference[];
	/** The second-role references as chosen, on a row that takes them (G6b). */
	guideSources?: SeedreamReference[];
	referenceDraft: ReferenceDraft;
	previewIndex: number;
	/** Where the shape field's value came from (G15): the preselect, the matcher or the creator. */
	ratioSource?: RatioSource;
	row: ImageQueueRow;
	/** The model's Queue-eligible operations; a choice appears when it has more than one. */
	operations: readonly ImageQueueOperation[];
	onOperation: (operation: ImageQueueOperation) => void;
	onEdit: () => void;
	/** The fields remount on an operation switch; focus returns to Operation (WCAG 3.2.2). */
	focusOperation?: boolean;
	connected: boolean;
	localCopies: LocalCopies;
	duplicateWarning: string | null;
	focusPreview: () => void;
	errors?: Partial<Record<string, string>>;
} = $props();
const id = $props.id();
let operationSelect: HTMLSelectElement | undefined = $state();
onMount(() => {
	if (focusOperation) operationSelect?.focus();
});
/** Match removes its own button, so focus moves to the shape field it set (WCAG 2.4.3). */
async function useMatch() {
	const wire = ratioField?.wire;
	onEdit();
	ratio.match();
	await tick();
	if (wire) document.getElementById(`${id}-${wire}`)?.focus();
}
const operationNames: Record<ImageQueueOperation, string> = {
	"text-to-image": "Create image",
	"reference-image-edit": "Edit with references",
	"image-background-removal": "Remove background",
	"sequential-image-set": "Create image series",
	"image-layer-decomposition": "Decompose image",
};
// A value the row's combinations refuse beside the current choices is offered but disabled.
const refused = $derived(refusedValues(row, draft.options));
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const valueLabel = (field: QueueField, value: unknown) =>
	field.wire === "output_format"
		? String(value).toUpperCase()
		: field.wire === promptOptimizationWire
			? sentence(String(value))
			: String(value);
const hint = $derived(
	`${row.prompt.min.toLocaleString("en-US")}–${derivedPromptLimit(row, sources.length).toLocaleString("en-US")} characters`,
);
const providerName = $derived(row.key.provider === "toapis" ? "ToAPIs" : "Poyo.ai");
const references = $derived(row.references);
const guides = $derived(row.guides);
// On a row with guides, each slot is named by its role: "Source image", "Reference image k".
const sourceLabel = (index: number) =>
	references && references.max > 1 ? `Source image ${index + 1}` : "Source image";
const preparation = $derived(localCopies.cleaned ? "cleans" : "checks and sends unchanged");
let selectionStatus = $state("");
// What a choice changed elsewhere: a field it refuses moves to its first allowed value. The page
// keys this component by row, so an announcement or a followed file never outlives its row.
let optionStatus = $state("");

// The field reference 1's shape sets (G15), and that input: empty, a link, or a local file with
// its staged copy's shape. A copy still listed for an earlier file at position 1 is not read.
const ratioField = $derived(shapeField(row));
const ratioInput = $derived.by((): RatioInput => {
	const first = sources[0];
	if (!first) return { kind: "empty" };
	if (first.kind === "url") return { kind: "link" };
	const copy = localCopies.at(1);
	const own = copy?.file === first.file ? copy : null;
	return { kind: "file", file: first.file, shape: own?.shape ?? null, failed: !!own?.failed };
});
/** Sets the shape field, or leaves an optional one out. */
function setShape(wire: string, value: DerivedDraft["options"][string] | undefined) {
	const { options, changes } = chooseOption(row, draft.options, wire, value);
	draft.options = options;
	if (changes.length) optionStatus = changes.map(resetAnnouncement).join(" ");
}
const ratio = new RatioFollower({
	role: "reference 1",
	label: () => fieldLabel(ratioField?.wire ?? ""),
	input: () => (ratioField ? ratioInput : undefined),
	source: () => ratioSource,
	setSource: (source) => {
		ratioSource = source;
	},
	value: () => (ratioField ? draft.options[ratioField.wire] : undefined),
	set: (value) => ratioField && setShape(ratioField.wire, value),
	target: (shape) => ratioFor(row, draft.options, shape),
	follows: (value) =>
		!!ratioField?.follows &&
		(ratioField.follows === "omit" ? value === undefined : value === ratioField.follows),
	revert: () => {
		if (ratioField?.preselect === undefined)
			return ratioField && setShape(ratioField.wire, undefined);
		draft.options = chooseOption(row, draft.options, ratioField.wire, ratioField.preselect).options;
	},
	announce: (text) => {
		optionStatus = text;
	},
});
// The status line on a closest-ratio row whose reference 1 is a link, unless matching is skipped.
const linkLine = $derived(linkLineFor(row, draft.options, ratioInput));

/** Sets one field; any other field the choice refuses is reset and announced. */
function apply(field: QueueField, value: Parameters<typeof chooseOption>[3]) {
	if (field.wire === ratioField?.wire) ratio.pick();
	// A shape field that is not the creator's follows reference 1 after any other choice, and
	// returns to a tier's verified ratio even while reference 1's shape is unknown.
	const following = ratioField && field.wire !== ratioField.wire ? ratio.matching : null;
	const match = following && ratioField ? { wire: ratioField.wire, ...following } : undefined;
	const { options, changes } = chooseOption(row, draft.options, field.wire, value, match);
	draft.options = options;
	// A re-matched shape field is announced as a match; a refusal or a verified tier as a reset.
	const matched = match ? ratio.rematched() : null;
	optionStatus = changes
		.map((change) => (matched && change.wire === match?.wire ? matched : resetAnnouncement(change)))
		.join(" ");
}
function choose(field: QueueField, text: string) {
	// An optional field's empty choice is "Model default": the request leaves it out.
	if (text === "" && field.optional) {
		apply(field, undefined);
		return;
	}
	const value = field.values?.find((offered) => String(offered) === text);
	if (value !== undefined) apply(field, value);
}
/** A typed custom size: kept as typed, and applied with its resets once it passes its checks. */
function enterSize(field: QueueField, text: string) {
	const typed = text.trim();
	// Clearing a typed size goes back to Model default on an optional field, else to its preselect.
	if (typed === "") {
		if (field.optional) return choose(field, "");
		const listed = field.preselect ?? field.values?.[0];
		if (listed !== undefined) apply(field, listed);
		return;
	}
	if (
		field.values?.includes(typed) ||
		(field.ratio && !typedRatioError(field.ratio, typed)) ||
		(field.custom && canonicalSize(typed) && !customSizeError(field.custom, typed))
	)
		apply(field, typed);
	else {
		if (field.wire === ratioField?.wire) ratio.pick();
		draft.options = { ...draft.options, [field.wire]: typed };
	}
}
/**
 * Choosing Custom drops the listed value, so the field asks for a size instead of sending it.
 * Focus stays on the select: arrow keys change a closed select's value (WCAG 3.2.2).
 */
function chooseCustom(field: QueueField) {
	if (field.wire === ratioField?.wire) ratio.pick();
	draft.options = { ...draft.options, [field.wire]: "" };
	optionStatus = "";
}
const customRefused = (field: QueueField) => !!refused[field.wire]?.some(isCustomSizeMatch);
const isListed = (field: QueueField) =>
	field.values?.some((value) => value === draft.options[field.wire]) ?? false;
// Images (multi-output image sets spec): a whole number keeps its value; anything else is kept
// as typed, so validation names the range. Ark clamps an out-of-range value on blur. The input
// formats with fraction digits, so a typed decimal point stays and "2.5" is refused, not read as 25.
const images = $derived(imagesField(row));
// A documented total of references and images (`seedream-4.md:26`), which Review enforces.
const imagesTotal = $derived(images && imageCountFor(row.key)?.total);
function chooseImages(wire: string, details: { value: string; valueAsNumber: number }) {
	const { valueAsNumber: count, value } = details;
	const n = Number.isSafeInteger(count) && String(count) === value.trim() ? count : value;
	if (n === draft.options[wire]) return;
	onEdit();
	draft.options = {
		...draft.options,
		[wire]: n,
	};
}
// Ark parses Images in en-US and drops a typed comma, so "2,5" would read as 25 and clamp to 8. A
// typed comma is the decimal point here, so "2,5" is the fraction 2.5 that validation refuses.
function commaAsPoint(event: InputEvent & { currentTarget: HTMLInputElement }) {
	if (!event.data?.includes(",")) return;
	event.preventDefault();
	const input = event.currentTarget;
	const start = input.selectionStart ?? input.value.length;
	const end = input.selectionEnd ?? start;
	const typed = event.data.replaceAll(",", ".");
	const next = input.value.slice(0, start) + typed + input.value.slice(end);
	if (!/^\d*(\.\d*)?$/.test(next)) return;
	input.setRangeText(typed, start, end, "end");
	input.dispatchEvent(
		new InputEvent("input", { bubbles: true, inputType: "insertText", data: typed }),
	);
}
// Text keeps its whitespace. Numeric fields are checked as whole numbers.
function enter(field: QueueField, text: string) {
	const { [field.wire]: _previous, ...rest } = draft.options;
	const isText = field.kind === "free-text";
	const value = isText ? text : text.trim();
	if (value === "" && field.optional && !isText) return apply(field, undefined);
	draft.options =
		value === ""
			? rest
			: { ...rest, [field.wire]: !isText && /^-?\d+$/.test(value) ? Number(value) : value };
}
</script>
<div class={requestFields}>
	<div class={requestField}>
		<span class={requestLabel}>API provider</span>
		{#if connected}
			<span>{providerName}</span>
		{:else}
			<a
				class={css(requestLink, {
					display: "inline-flex",
					alignItems: "center",
					width: "fit-content",
					minHeight: "44px",
				})}
				href={`/settings/providers/${row.key.provider}`}
				>Connect {providerName} in Settings</a
			>
		{/if}
	</div>
	{#if operations.length > 1}
		<div class={[requestField, requestLabel]}>
			<label for={`${id}-operation`}>Operation</label>
			<select
				bind:this={operationSelect}
				class={requestControl}
				id={`${id}-operation`}
				value={row.key.operation}
				onchange={(event) => onOperation(event.currentTarget.value as ImageQueueOperation)}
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
			{#if row.heldEdit}
				<p class={requestHelp}>
					{operationNames["reference-image-edit"]} · Review only. {row.heldEdit}
				</p>
			{/if}
		</div>
	{/if}
</div>
{#if references && guides && referenceDraft.guides}
	<fieldset class={requestFieldset} aria-describedby={`${id}-source-help`}>
		<legend class={requestLegend}>Source image</legend>
		<p class={requestHelp} id={`${id}-source-help`}>
			Queue edits
			{references.max === 1
				? "one source image"
				: `${references.min}–${references.max} source images`}: a public image URL or a local JPEG
			or PNG file that Siluet {preparation} before upload.
		</p>
		{#if duplicateWarning}
			<p class={requestError} role="status">{duplicateWarning}</p>
		{:else if errors.references}
			<p class={requestError} role="status">{errors.references}</p>
		{/if}
		<ImageReferenceSlots
			{onEdit}
			provider={row.key.provider}
			{id}
			group="source"
			labelOf={sourceLabel}
			bind:references={sources}
			bind:referenceDraft
			max={references.max}
			bind:previewIndex
			bind:status={selectionStatus}
			{localCopies}
			{focusPreview}
		/>
	</fieldset>
	<fieldset class={requestFieldset} aria-describedby={`${id}-guide-help`}>
		<legend class={requestLegend}>Reference images, up to {guides.max} (optional)</legend>
		<p class={requestHelp} id={`${id}-guide-help`}>
			{#if guides.role}
				{guides.role}.
			{/if}
			Public image URLs or local JPEG and PNG files, which count toward the 10 files Poyo.ai uploads
			in one request. {guidesCaveat}
		</p>
		{#if !duplicateWarning && errors.guides}
			<p class={requestError} role="status">{errors.guides}</p>
		{/if}
		<ImageReferenceSlots
			{onEdit}
			provider={row.key.provider}
			{id}
			group="guide"
			labelOf={(index) => `Reference image ${index + 1}`}
			bind:references={guideSources}
			bind:referenceDraft
			slots={referenceDraft.guides}
			max={guides.max}
			offset={referenceDraft.slots.length}
			bind:previewIndex
			bind:status={selectionStatus}
			{localCopies}
			{focusPreview}
		/>
	</fieldset>
	<p class={[requestHelp, css({ _empty: { position: "absolute" } })]} role="status">
		{selectionStatus}
	</p>
{:else if references}
	<fieldset class={requestFieldset} aria-describedby={`${id}-reference-help`}>
		<legend class={requestLegend}>Reference images</legend>
		<p class={requestHelp} id={`${id}-reference-help`}>
			Queue supports
			{references.min === references.max
				? references.max
				: references.min
					? `${references.min}–${references.max}`
					: `up to ${references.max}`}
			{references.max === 1 ? "reference" : "references in order"}: public image URLs or
			{offersBriaGif(row.key)
				? "local JPEG, PNG, still WebP or single-frame GIF files (WebP and GIF up to 10 MB)"
				: "local JPEG and PNG files"}
			that Siluet {preparation} before upload.
			{#if isQwenWebpKey(row.key)}
				A local still WebP up to 10 MB and 384–3,072 pixels per side can be the sole reference.
			{/if}
			{referenceLimitSentence(references, row.key.provider)}
			{orderSentence(references, row.key.provider)}
		</p>
		{#if duplicateWarning}
			<p class={requestError} role="status">{duplicateWarning}</p>
		{:else if errors.references}
			<p class={requestError} role="status">{errors.references}</p>
		{/if}
		<ImageReferenceSlots
			{onEdit}
			provider={row.key.provider}
			gif={offersBriaGif(row.key)}
			{id}
			bind:references={sources}
			bind:referenceDraft
			max={references.max}
			bind:previewIndex
			bind:status={selectionStatus}
			{localCopies}
			{focusPreview}
		/>
	</fieldset>
	<p class={[requestHelp, css({ _empty: { position: "absolute" } })]} role="status">
		{selectionStatus}
	</p>
{/if}
<ImagePrompt
	bind:prompt={draft.prompt}
	{onEdit}
	operation={references && (references.min || sources.length) ? "edit" : "generate"}
	error={errors.prompt}
	{hint}
/>
{#if !row.prompt.documented}
	<p class={requestHelp}>
		{providerName} documents no character limit for this model, so Siluet keeps its own
		{row.prompt.max.toLocaleString("en-US")}-character limit.
	</p>
{/if}
{#if row.fields.length}
	<div class={requestFields} data-derived-fields>
		{#each row.fields as field (field.wire)}
			{@const leftOut = leftOutLine(row, draft.options, field.wire)}
			{#if leftOut}
				<div class={requestField}>
					<span class={requestLabel}>{sentence(fieldLabel(field.wire))}</span>
					<p class={requestHelp}>{leftOut}</p>
				</div>
			{:else if field.kind === "enum"}
				<div class={[requestField, requestLabel]}>
					<label for={`${id}-${field.wire}`}
						>{sentence(fieldLabel(field.wire))}{field.optional ? " (optional)" : ""}</label
					>
					<select
						class={requestControl}
						id={`${id}-${field.wire}`}
						value={(field.custom || field.ratio) &&
						!isListed(field) &&
						draft.options[field.wire] !== undefined
							? "custom"
							: String(draft.options[field.wire] ?? "")}
						aria-invalid={!!errors[field.wire]}
						aria-describedby={field.optional ? `${id}-${field.wire}-help` : undefined}
						onchange={(event) =>
							event.currentTarget.value === "custom"
								? chooseCustom(field)
								: choose(field, event.currentTarget.value)}
					>
						{#if field.optional}
							<option value="">Model default</option>
						{/if}
						{#each field.values ?? [] as value (String(value))}
							<option value={String(value)} disabled={refusedBy(refused[field.wire], value)}>
								{valueLabel(field, value)}
							</option>
						{/each}
						{#if field.custom}
							<option value="custom" disabled={customRefused(field)}>Custom WIDTHxHEIGHT</option>
						{:else if field.ratio}
							<option value="custom">Custom W:H</option>
						{/if}
					</select>
					{#if field.custom || field.ratio}
						<label class={requestLabel} for={`${id}-${field.wire}-custom`}>
							Custom {fieldLabel(field.wire)} ({field.ratio ? "W:H" : "WIDTHxHEIGHT"})
						</label>
						<input
							class={requestControl}
							id={`${id}-${field.wire}-custom`}
							inputmode="text"
							autocomplete="off"
							placeholder={field.ratio ? "7:5" : "2048x1536"}
							disabled={customRefused(field)}
							value={isListed(field) ? "" : String(draft.options[field.wire] ?? "")}
							aria-invalid={!!errors[field.wire]}
							oninput={(event) => enterSize(field, event.currentTarget.value)}
						>
					{/if}
					{#if errors[field.wire]}
						<p class={requestError} role="status">{errors[field.wire]}</p>
					{:else if field.optional}
						<p class={requestHelp} id={`${id}-${field.wire}-help`}>{optionalHelp(field)}</p>
					{/if}
				</div>
			{:else if field === images || field.wire === "max_images"}
				<NumberInput.Root
					class={requestField}
					ids={{ input: `${id}-${field.wire}`, label: `${id}-${field.wire}-label` }}
					min={field.min}
					max={field.max}
					step={1}
					value={String(draft.options[field.wire] ?? "")}
					formatOptions={{ useGrouping: false }}
					invalid={!!errors[field.wire]}
					onValueChange={(details) => chooseImages(field.wire, details)}
				>
					<NumberInput.Label class={requestLabel}
						>{field.wire === "max_images" ? "Maximum images" : "Images"}</NumberInput.Label
					>
					<NumberInput.Control class={imagesControl}>
						<NumberInput.DecrementTrigger class={imagesStep} aria-label="Fewer images"
							>−</NumberInput.DecrementTrigger
						>
						<NumberInput.Input
							class={requestControl}
							aria-describedby={`${id}-${field.wire}-help`}
							onbeforeinputcapture={commaAsPoint}
						/>
						<NumberInput.IncrementTrigger class={imagesStep} aria-label="More images"
							>+</NumberInput.IncrementTrigger
						>
					</NumberInput.Control>
					{#if errors[field.wire]}
						<p class={requestError} role="status" id={`${id}-${field.wire}-help`}>
							{errors[field.wire]}
						</p>
					{:else}
						<p class={requestHelp} id={`${id}-${field.wire}-help`}>
							{#if field.wire === "max_images"}
								2–15 including the base. The provider may return fewer images.
							{:else}
								{field.min}–{field.max}{imagesTotal
									? `, and at most ${imagesTotal} references and images together`
									: ""}. Two or more save together as one Gallery set.
							{/if}
						</p>
					{/if}
				</NumberInput.Root>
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
						disabled={refusedBy(refused[field.wire], draft.options[field.wire] !== true)}
						aria-invalid={!!errors[field.wire]}
						onchange={(event) => apply(field, event.currentTarget.checked)}
					>
					{sentence(fieldLabel(field.wire))}</label
				>
				{#if errors[field.wire]}
					<p class={requestError} role="status">{errors[field.wire]}</p>
				{/if}
			{:else}
				{@const fieldId = `${id}-${field.wire}`}
				{@const error = errors[field.wire]}
				{@const isText = field.kind === "free-text"}
				<div class={[requestField, requestLabel, isText && css({ gridColumn: "1 / -1" })]}>
					<label for={fieldId}
						>{sentence(fieldLabel(field.wire))}{field.optional ? " (optional)" : ""}</label
					>
					{#if isText}
						<textarea
							class={requestControl}
							id={fieldId}
							rows="2"
							autocomplete="off"
							value={String(draft.options[field.wire] ?? "")}
							aria-invalid={!!error}
							aria-describedby={`${fieldId}-help`}
							oninput={(event) => enter(field, event.currentTarget.value)}
						></textarea>
					{:else}
						<input
							class={requestControl}
							id={fieldId}
							inputmode="numeric"
							autocomplete="off"
							disabled={refusedBy(refused[field.wire], 0)}
							value={String(draft.options[field.wire] ?? "")}
							aria-invalid={!!error}
							oninput={(event) => enter(field, event.currentTarget.value)}
						>
					{/if}
					{#if error || field.optional || isText}
						<p
							id={`${fieldId}-help`}
							class={error ? requestError : requestHelp}
							role={error ? "status" : undefined}
						>
							{error ?? optionalHelp(field)}
						</p>
					{/if}
				</div>
			{/if}
		{/each}
	</div>
	<p
		class={[requestHelp, css({ _empty: { position: "absolute" } })]}
		role="status"
		data-option-status
	>
		{optionStatus}
	</p>
	{#if linkLine}
		<p class={requestHelp}>{linkLine}</p>
	{/if}
	{#if ratio.notice}
		{@const notice = ratio.notice}
		<div class={css({ display: "grid", gap: "0.25rem" })}>
			<p class={requestHelp}>{notice.text}</p>
			<button class={referenceAction} type="button" onclick={useMatch}>
				{notice.button}
			</button>
		</div>
	{/if}
{/if}
