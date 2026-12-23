<script lang="ts">
import { onMount, tick } from "svelte";
import { offersBriaGif } from "#lib/shared/image-studio/bria-gif.ts";
import type {
	ReferenceDraft,
	ReferenceSlotDraft,
} from "#lib/shared/image-studio/composer-draft.ts";
import { decimalOption } from "#lib/shared/image-studio/decimal.ts";
import {
	chooseOption,
	type DerivedDraft,
	derivedPromptLimit,
	fieldLabel,
	leftOutLine,
	linkLineFor,
	ratioFor,
	resetAnnouncement,
	shapeField,
} from "#lib/shared/image-studio/derived.ts";
import {
	languageLabel,
	type ReviewGuidance,
	refusedValues,
} from "#lib/shared/image-studio/derived-review.ts";
import {
	isLocalizedKey,
	maxInputPositions,
	type SeedreamReference,
} from "#lib/shared/image-studio/references.ts";
import type { ImageReviewGuidance } from "#lib/shared/image-studio/review-guidance.ts";
import { refusedBy } from "#lib/shared/media-catalog/combination.ts";
import {
	canonicalSize,
	customSizeError,
	isCustomSizeMatch,
	typedRatioError,
} from "#lib/shared/media-catalog/custom-size.ts";
import { expectedImageType } from "#lib/shared/media-catalog/formats.ts";
import { geminiOutput } from "#lib/shared/media-catalog/gemini-output.ts";
import { geminiSafety } from "#lib/shared/media-catalog/gemini-safety.ts";
import { geminiThinking } from "#lib/shared/media-catalog/gemini-thinking.ts";
import { imagesField } from "#lib/shared/media-catalog/image-counts.ts";
import { isToapisMuseImage2 } from "#lib/shared/media-catalog/muse.ts";
import { promptOptimizationWire } from "#lib/shared/media-catalog/prompt-optimization.ts";
import type {
	ImageQueueOperation,
	ImageQueueRow,
	QueueField,
} from "#lib/shared/media-catalog/queue-row.ts";
import type { RatioInput, RatioSource } from "#lib/shared/media-catalog/ratio-match.ts";
import { seedreamSearchWire } from "#lib/shared/media-catalog/seedream-search.ts";
import { nanoStandardOperation, nanoThinkingWire } from "#lib/shared/media-catalog/toapis-nano.ts";
import { providerNames } from "#lib/shared/providers/connections.ts";
import { capitalised, grouped } from "#lib/shared/text.ts";
import { css } from "#styled-system/css";
import RatioNotice from "../media-catalog/RatioNotice.svelte";
import { RatioFollower } from "../media-catalog/ratio-follower.svelte.ts";
import type { LocalCopies } from "../studio/local-copy.svelte.ts";
import {
	referenceAction,
	requestControl,
	requestError,
	requestField,
	requestFields,
	requestFieldset,
	requestHelp,
	requestLabel,
	requestLegend,
} from "../studio/request-styles.ts";
import { actions } from "../studio/review-styles.ts";
import ImageCount from "./ImageCount.svelte";
import ImagePrompt from "./ImagePrompt.svelte";
import ImageReferenceSlots from "./ImageReferenceSlots.svelte";
import ImageSelect from "./ImageSelect.svelte";
import MoreOptions from "./MoreOptions.svelte";
import ProviderField from "./ProviderField.svelte";
import { reserveIdentity } from "./reference-slots.ts";

let {
	draft = $bindable(),
	sources = $bindable(),
	guideSources = $bindable([]),
	referenceDraft = $bindable(),
	previewIndex = $bindable(),
	museTier = $bindable(),
	ratioSource = $bindable("default"),
	row,
	guidance,
	copy,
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
	museTier?: string;
	/** Where the shape field's value came from (G15): the preselect, the matcher or the creator. */
	ratioSource?: RatioSource;
	row: ImageQueueRow;
	guidance: ReviewGuidance;
	copy: ImageReviewGuidance["fields"];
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
const operationId = `${id}-operation`;
onMount(() => {
	if (focusOperation) document.getElementById(operationId)?.focus();
});
/** Match removes its own button, so focus moves to the shape field it set (WCAG 2.4.3). */
async function useMatch() {
	const wire = ratioField?.wire;
	onEdit();
	const restore = tierNotice;
	ratio.match();
	if (restore && draft.options.resolution) optionStatus += ` ${restore}`;
	await tick();
	if (wire) document.getElementById(`${id}-${wire}`)?.focus();
}
// A value the row's combinations refuse beside the current choices is offered but disabled.
const refused = $derived(refusedValues(row, draft.options));
const visibleFields = $derived(
	row.fields.filter(
		(field) =>
			!field.wire.startsWith("metadata.safetySettings.") &&
			(field.wire !== geminiOutput.quality || draft.options[geminiOutput.mime] === "image/jpeg"),
	),
);
const safetyFields = $derived(
	geminiSafety.flatMap(({ threshold, method }) =>
		row.fields.filter(
			({ wire }) =>
				wire === threshold || (wire === method && draft.options[threshold] !== undefined),
		),
	),
);
const nanoStandard = $derived(nanoStandardOperation(row.key));
function valueLabel(field: QueueField, value: unknown) {
	const text = String(value);
	if (field.wire === "source_language" || field.wire === "target_language")
		return languageLabel(value);
	if (field.wire === "output_format") return text.toUpperCase();
	if (field.wire === geminiOutput.mime) return expectedImageType(text, row.key)?.name;
	if (field.wire === promptOptimizationWire) return capitalised(text);
	if (field.wire === seedreamSearchWire) return "Request web search";
	if (nanoStandard) {
		if (field.wire === "metadata.grounding") return copy.search[text] ?? text;
		if (field.wire === nanoThinkingWire)
			return text === "min" ? "Minimal" : text === "auto" ? "Automatic" : capitalised(text);
		if (field.wire === "metadata.media_resolution") return capitalised(text.replace("_", " "));
	}
	return text;
}

function enumChoices(field: QueueField) {
	const choices = (field.values ?? []).map((value) => ({
		value: String(value),
		label: valueLabel(field, value),
		disabled: refusedBy(refused[field.wire], value),
	}));
	if (field.optional) choices.unshift({ value: "", label: "Model default", disabled: false });
	else if (field.wire === "target_language")
		choices.unshift({ value: "", label: "Choose a target language", disabled: true });
	else if (draft.options[field.wire] === undefined)
		choices.unshift({ value: "", label: `Choose a ${fieldLabel(field.wire)}`, disabled: true });
	if (field.custom || field.ratio)
		choices.push({
			value: "custom",
			label: field.custom ? "Custom WIDTHxHEIGHT" : "Custom W:H",
			disabled: !!field.custom && customRefused(field),
		});
	return choices;
}

const hint = $derived(
	`${grouped(row.prompt.min)}–${grouped(derivedPromptLimit(row, sources.length))} characters`,
);
const providerName = $derived(providerNames[row.key.provider]);
const references = $derived(row.references);
const guides = $derived(row.guides);
const localized = $derived(isLocalizedKey(row.key));
const fullGuides = $derived(
	guideSources.length > 3 && operations.includes("localized-mask-image-edit"),
);
const kling = $derived(references?.elements);
// O3 text takes elements alone, so its one group holds the rules, the elements and Add.
const elementsOnly = $derived(references?.max === 0);
const stack = $derived(elementsOnly ? css({ display: "grid", gap: "0.75rem" }) : undefined);
// On a row with guides, each slot is named by its role: "Source image", "Reference image k".
const sourceLabel = (index: number) =>
	localized
		? index
			? "Mask"
			: "Source image"
		: references && references.max > 1
			? `Source image ${index + 1}`
			: "Source image";
const preparation = $derived(localCopies.cleaned ? "cleans" : "checks and sends unchanged");
let selectionStatus = $state("");
// What a choice changed elsewhere: a field it refuses moves to its first allowed value. The page
// keys this component by row, so an announcement or a followed file never outlives its row.
let optionStatus = $state("");

// The field reference 1's shape sets (G15), and that input: empty, a link, or a local file with
// its staged copy's shape. A copy still listed for an earlier file at position 1 is not read.
const ratioField = $derived(shapeField(row));
// Custom Muse sizes omit the tier. Keep it outside the request until a preset or Match needs it.
const lastTier = $derived(museTier ?? "2K");
const muse = $derived(isToapisMuseImage2(row.key));
const tierNotice = $derived(
	muse && !draft.options.resolution ? `Resolution restored to ${lastTier}.` : "",
);
function presetOptions() {
	return muse && !draft.options.resolution
		? { ...draft.options, resolution: lastTier }
		: draft.options;
}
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
	const { options, changes } = chooseOption(row, presetOptions(), wire, value);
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
	target: (shape) => ratioFor(row, presetOptions(), shape),
	follows: (value) =>
		!!ratioField?.follows &&
		(ratioField.follows === "omit" ? value === undefined : value === ratioField.follows),
	revert: () => {
		if (ratioField?.preselect === undefined)
			return ratioField && setShape(ratioField.wire, undefined);
		draft.options = chooseOption(
			row,
			presetOptions(),
			ratioField.wire,
			ratioField.preselect,
		).options;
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
	const restore = tierNotice;
	const current = field.wire === "size" ? presetOptions() : draft.options;
	const { options, changes } = chooseOption(row, current, field.wire, value, match);
	draft.options = options;
	// A re-matched shape field is announced as a match; a refusal or a verified tier as a reset.
	const matched = match ? ratio.rematched() : null;
	optionStatus =
		(options.resolution && restore) ||
		changes
			.map((change) =>
				matched && change.wire === match?.wire ? matched : resetAnnouncement(change),
			)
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
	if (muse && field.wire === "size" && !field.values?.includes(text)) {
		return chooseCustom(field, text);
	}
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
function chooseCustom(field: QueueField, text = "") {
	if (field.wire === ratioField?.wire) ratio.pick();
	const options = { ...draft.options, [field.wire]: text };
	if (muse && field.wire === "size") {
		if (typeof options.resolution === "string") {
			museTier = options.resolution;
			optionStatus = "Resolution left out for a custom size.";
		}
		delete options.resolution;
	} else optionStatus = "";
	draft.options = options;
}
const customRefused = (field: QueueField) => !!refused[field.wire]?.some(isCustomSizeMatch);
const isListed = (field: QueueField) =>
	field.values?.some((value) => value === draft.options[field.wire]) ?? false;
// Images (multi-output image sets spec): a whole number keeps its value; anything else is kept
// as typed, so validation names the range. Ark clamps an out-of-range value on blur. The input
// formats with fraction digits, so a typed decimal point stays and "2.5" is refused, not read as 25.
const images = $derived(imagesField(row));
// A documented total of references and images (`seedream-4.md:26`), which Review enforces.
const imagesTotal = $derived(guidance.imageCount?.total);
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
// Preserve the spelling through each keystroke, including trailing zeros and partial edits.
const decimalText = $state<Record<string, string>>({});
function enter(field: QueueField, text: string) {
	if (field.kind === "number") {
		decimalText[field.wire] = text;
		return apply(field, decimalOption(text.trim()));
	}
	const { [field.wire]: _previous, ...rest } = draft.options;
	const isText = field.kind === "free-text" || field.kind === "color";
	const value = isText ? text : text.trim();
	if (value === "" && field.optional && !isText) return apply(field, undefined);
	// Keep invalid integers as typed, including unsafe literals that Number would round.
	const integer = !isText && /^-?\d+$/.test(value) ? Number(value) : NaN;
	const entered = Number.isSafeInteger(integer) ? integer : value;
	if (field.wire === geminiThinking.budget && draft.options[geminiThinking.level] !== undefined)
		return apply(field, entered);
	draft.options = value === "" ? rest : { ...rest, [field.wire]: entered };
}
const groups = $derived(referenceDraft.elements ?? []);
const offset = (index: number) =>
	sources.length + groups.slice(0, index).reduce((sum, g) => sum + g.views.length, 0);
const elementRulesId = `${id}-element-rules`;
const full = $derived(groups.length >= 7 || sources.length + groups.length >= 10);
/** Empty the status first, so the same words are announced again. The elements render meanwhile. */
async function announce(text: string) {
	selectionStatus = "";
	await tick();
	selectionStatus = text;
}
// At its limit Add is disabled, so focus moves to the new element's file input.
async function add() {
	onEdit();
	const key = reserveIdentity(referenceDraft);
	referenceDraft.elements = [
		...groups,
		{ key, slots: [{ key, identity: key, privateName: "" }], views: [] },
	];
	await announce(`Element ${groups.length} added.`);
	if (full) document.getElementById(`${id}-element-${key}-${key}`)?.focus();
}
// The pressed button may have gone or be disabled now, so focus the next useful one.
async function change(index: number, by: number) {
	onEdit();
	const [group] = groups.splice(index, 1);
	if (by) groups.splice(index + by, 0, group);
	previewIndex = 0;
	await announce(
		`Element ${index + 1} ${by ? `is now ${index + by + 1} of ${groups.length}` : `removed, ${groups.length} left`}. ${copy.checkTags}`,
	);
	const at = Math.min(index + by, groups.length - 1);
	const button = (name: string) =>
		document.getElementById(at < 0 ? `${id}-add` : `${id}-${at}-${name}`) as HTMLButtonElement;
	const same = button(by ? (by < 0 ? "up" : "down") : "remove");
	(same.disabled ? button(by < 0 ? "down" : "up") : same).focus();
}
</script>
{#snippet slots(
	items: SeedreamReference[],
	max: number,
	group: string,
	rows: ReferenceSlotDraft[],
	offset: number,
	labelOf?: (i: number) => string,
)}
	<ImageReferenceSlots
		linksOnly={localized || !!draft.continues}
		guidesAttached={localized && !!guideSources.length}
		{id}
		{group}
		provider={row.key.provider}
		{onEdit}
		{focusPreview}
		{localCopies}
		{referenceDraft}
		references={items}
		slots={rows}
		{max}
		{offset}
		bind:previewIndex
		bind:status={selectionStatus}
		{labelOf}
		gif={offersBriaGif(row.key)}
	/>
{/snippet}
{#snippet elementEditor()}
	{#each groups as group, index (group.key)}
		<fieldset class={requestFieldset}>
			<legend class={requestLegend}>@Element{index + 1}</legend>
			<p class={requestHelp} id={`${id}-element-${group.key}-help`}>
				{guidance.reference?.elementHelp}
			</p>
			{@render slots(
				group.views,
				4,
				`element-${group.key}`,
				group.slots,
				offset(index),
				(i) => `@Element${index + 1} ${i ? `angle ${i}` : "frontal view"}`,
			)}
			<div class={actions}>
				{#each [
					["up", -1],
					["down", 1],
					["remove", 0],
				] as const as [name, by] (name)}
					<button
						class={referenceAction}
						type="button"
						id={`${id}-${index}-${name}`}
						disabled={!!by && !groups[index + by]}
						onclick={() => change(index, by)}
					>
						{by ? "Move" : "Remove"} element {index + 1} {by ? name : ""}
					</button>
				{/each}
			</div>
		</fieldset>
	{/each}
	<button
		class={referenceAction}
		type="button"
		id={`${id}-add`}
		aria-describedby={elementsOnly ? `${id}-count` : undefined}
		disabled={full}
		onclick={add}
	>
		Add element
	</button>
{/snippet}
<div class={requestFields}>
	<ProviderField provider={row.key.provider} {connected} />
	{#if operations.length > 1}
		<ImageSelect
			label="Operation"
			id={operationId}
			value={row.key.operation}
			choices={operations.map((value) => ({
				value,
				label: copy.operations[value],
				disabled: fullGuides && value === "localized-mask-image-edit",
			}))}
			onchange={onOperation}
		/>
		{#if fullGuides}
			<button
				type="button"
				class={referenceAction}
				onclick={() => onOperation("localized-mask-image-edit")}
			>
				Clear attachments and switch to localized mask edit
			</button>
		{:else if guides && operations.length > 1 && (sources.length || guideSources.length)}
			<p class={requestHelp}>{copy.clears}</p>
		{/if}
	{:else}
		<div class={requestField}>
			<span class={requestLabel}>Operation</span>
			<span>{copy.operations[row.key.operation]}</span>
			{#if row.heldEdit}
				<p class={requestHelp}>
					{copy.operations["reference-image-edit"]} · Review only. {row.heldEdit}
				</p>
			{/if}
		</div>
	{/if}
</div>
{#if references && guidance.reference}
	{@const help = guidance.reference}
	{@const guided = guides && referenceDraft.guides}
	{@const group = guided ? "source" : "reference"}
	{@const helpId = `${id}-${group}-help`}
	<fieldset
		class={[requestFieldset, stack]}
		aria-describedby={kling ? `${helpId} ${elementRulesId}` : helpId}
	>
		<legend class={requestLegend}>
			{localized
				? "Source image and mask"
				: guided
					? "Source image"
					: references.max
						? "Reference images"
						: "Elements"}
		</legend>
		<p class={requestHelp} id={helpId}>
			{#if draft.continues}
				Follow-ups take public image links only. Start fresh to attach local files.
			{:else if localized}
				{help.sourceIntro} {help.order} {help.limit} {copy.maskOrder}
			{:else}
				{guided ? help.sourceIntro : help.intro} that Siluet {preparation} before upload.
			{/if}
			{#if !guided}
				{help.webp ?? ""} {help.limit} {help.order}
			{/if}
		</p>
		{#if kling}
			<div id={elementRulesId} class={stack}>
				<p class={requestHelp}>{help.elementRules}</p>
				<p class={requestHelp} id={`${id}-count`}>
					{sources.length + groups.length} of {elementsOnly ? 7 : "10 images and"} elements ·
					{offset(groups.length)}
					of {elementsOnly ? 28 : maxInputPositions} positions
				</p>
			</div>
		{/if}
		{#if duplicateWarning}
			<p class={requestError} role="status">{duplicateWarning}</p>
		{:else if errors.references}
			<p class={requestError} role="status">{errors.references}</p>
		{/if}
		{#if references.max}
			{@render slots(
				sources,
				references.max,
				group,
				referenceDraft.slots,
				0,
				guided
					? sourceLabel
					: kling === true
						? (index) => `Reference image ${index + 1} · @Image${index + 1}`
						: undefined,
			)}
		{:else}
			{@render elementEditor()}
		{/if}
	</fieldset>
	{#if kling && !elementsOnly}
		{@render elementEditor()}
	{/if}
	{#if guides && referenceDraft.guides && (!localized || sources.length === 2)}
		<fieldset class={requestFieldset} aria-describedby={`${id}-guide-help`}>
			<legend class={requestLegend}>
				{localized ? "Guides" : "Reference images"}, up to {guides.max} (optional)
			</legend>
			<p class={requestHelp} id={`${id}-guide-help`}>
				{help.guideHelp}
			</p>
			{#if !duplicateWarning && errors.guides}
				<p class={requestError} role="status">{errors.guides}</p>
			{/if}
			{@render slots(
				guideSources,
				guides.max,
				"guide",
				referenceDraft.guides,
				referenceDraft.slots.length,
				localized ? (index) => `Guide ${index + 1}` : undefined,
			)}
		</fieldset>
	{/if}
	<p class={[requestHelp, css({ _empty: { position: "absolute" } })]} role="status">
		{selectionStatus}
	</p>
{/if}
{#if row.key.operation !== "image-translation"}
	<ImagePrompt
		copy={copy.prompt}
		bind:prompt={draft.prompt}
		{onEdit}
		operation={references && (references.min || sources.length) ? "edit" : "generate"}
		error={errors.prompt}
		{hint}
	/>
	{#if !row.prompt.documented}
		<p class={requestHelp}>
			{providerName} documents no character limit for this model, so Siluet keeps its own
			{grouped(row.prompt.max)}-character limit.
		</p>
	{/if}
{/if}
{#snippet optionFields(fields: readonly QueueField[], grouped = false)}
	{#each fields as field (field.wire)}
		{@const wire = field.wire}
		{@const fieldId = `${id}-${wire}`}
		{@const helpId = `${fieldId}-help`}
		{@const label = capitalised(fieldLabel(wire))}
		{@const current = draft.options[wire]}
		{@const text = String(current ?? "")}
		{@const error = errors[wire]}
		{@const rejected = refused[wire]}
		{@const leftOut = !grouped && leftOutLine(row, draft.options, wire)}
		{#if leftOut}
			<div class={requestField}>
				<span class={requestLabel}>{label}</span>
				<p class={requestHelp}>{leftOut}</p>
			</div>
		{:else if field === images || (wire === "max_images" && field.kind !== "enum")}
			<ImageCount
				id={fieldId}
				{field}
				{imagesTotal}
				layersHelp={copy.layers}
				value={text}
				{error}
				onValueChange={(details) => chooseImages(wire, details)}
			/>
		{:else if field.kind === "boolean"}
			<label
				class={[
					requestLabel,
					css({ display: "flex", alignItems: "center", gap: "0.5rem", minHeight: "44px" }),
				]}
				><input
					class={css({ accentColor: "accent" })}
					type="checkbox"
					checked={current === true}
					disabled={refusedBy(rejected, current !== true)}
					aria-invalid={!!error}
					onchange={(event) => apply(field, event.currentTarget.checked)}
				>
				{label}</label
			>
			{#if error}
				<p class={requestError} role="status">{error}</p>
			{/if}
		{:else}
			{@const isText = field.kind === "free-text" || field.kind === "color"}
			<div class={[requestField, requestLabel, isText && css({ gridColumn: "1 / -1" })]}>
				<label for={fieldId}
					>{field.kind === "enum" && nanoStandard && wire === "metadata.grounding"
						? "Search"
						: label}{field.optional ? " (optional)" : ""}</label
				>
				{#if field.kind === "enum"}
					<select
						class={requestControl}
						id={fieldId}
						value={(field.custom || field.ratio) && !isListed(field) && current !== undefined
							? "custom"
							: text}
						aria-invalid={!!error}
						aria-describedby={error
							? helpId
							: grouped
								? `${id}-safety-help`
								: field.optional
									? helpId
									: undefined}
						onchange={(event) =>
							event.currentTarget.value === "custom"
								? chooseCustom(field)
								: choose(field, event.currentTarget.value)}
					>
						{#each enumChoices(field) as choice (choice.value)}
							<option value={choice.value} disabled={choice.disabled}>{choice.label}</option>
						{/each}
					</select>
					{#if field.custom || field.ratio}
						<label class={requestLabel} for={`${fieldId}-custom`}>
							Custom {fieldLabel(wire)} ({field.ratio ? "W:H" : "WIDTHxHEIGHT"})
						</label>
						<input
							class={requestControl}
							id={`${fieldId}-custom`}
							inputmode="text"
							autocomplete="off"
							placeholder={field.ratio ? "7:5" : "2048x1536"}
							disabled={customRefused(field)}
							value={isListed(field) ? "" : text}
							aria-invalid={!!error}
							aria-describedby={error ? helpId : undefined}
							oninput={(event) => enterSize(field, event.currentTarget.value)}
						>
					{/if}
				{:else if isText}
					<textarea
						class={requestControl}
						id={fieldId}
						rows="2"
						autocomplete="off"
						value={text}
						aria-invalid={!!error}
						aria-describedby={helpId}
						oninput={(event) => enter(field, event.currentTarget.value)}
					></textarea>
				{:else}
					<input
						class={requestControl}
						id={fieldId}
						inputmode={field.kind === "number" ? "decimal" : "numeric"}
						aria-describedby={field.optional || error ? helpId : undefined}
						autocomplete="off"
						disabled={refusedBy(rejected, 0)}
						value={decimalText[wire] ?? text}
						aria-invalid={!!error}
						oninput={(event) => enter(field, event.currentTarget.value)}
					>
				{/if}
				{#if error || (field.optional && !grouped) || isText}
					<p
						id={helpId}
						class={error ? requestError : requestHelp}
						role={error ? "status" : undefined}
					>
						{error ?? guidance.help[wire]}
					</p>
				{/if}
			</div>
		{/if}
	{/each}
{/snippet}
{#if row.fields.length}
	<div class={requestFields} data-derived-fields>
		{@render optionFields(visibleFields)}
	</div>
	{#if safetyFields.length}
		<MoreOptions title="Safety settings">
			<div class={css({ display: "grid", gap: "0.75rem" })}>
				<p class={requestHelp} id={`${id}-safety-help`}>
					{copy.safety}
				</p>
				{@render optionFields(safetyFields, true)}
			</div>
		</MoreOptions>
	{/if}
	<RatioNotice status={optionStatus} {linkLine} {ratio} onmatch={useMatch} />
{/if}
