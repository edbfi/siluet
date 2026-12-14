<script lang="ts">
import { untrack } from "svelte";
import {
	createReferenceDraft,
	type ReferenceDraft,
} from "#lib/shared/image-studio/composer-draft.ts";
import { referenceCap, referenceFileHelp } from "#lib/shared/image-studio/references.ts";
import {
	type SeedreamDraft,
	type SeedreamOperation,
	seedreamFormats,
	switchSeedreamDraft,
	type validateSeedreamDraft,
} from "#lib/shared/image-studio/seedream.ts";
import {
	poyoPromptLimits,
	type SeedreamProvider,
	seedreamBackgrounds,
	toapisPromptMax,
} from "#lib/shared/image-studio/seedream-options.ts";
import type { RatioInput, RatioSource } from "#lib/shared/media-catalog/ratio-match.ts";
import {
	releasedImageOperations,
	releasedProviders,
	seedreamModel,
} from "#lib/shared/media-catalog/registry.ts";
import { standardPromptSupported } from "#lib/shared/media-catalog/toapis/seedream-5.5.ts";
import { providerNames } from "#lib/shared/providers/connections.ts";
import { css } from "#styled-system/css";
import type { LocalCopies } from "../studio/local-copy.svelte.ts";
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
} from "../studio/request-styles.ts";
import ImagePrompt from "./ImagePrompt.svelte";
import ImageReferenceGuidance from "./ImageReferenceGuidance.svelte";
import ImageReferenceSlots from "./ImageReferenceSlots.svelte";
import SeedreamSize from "./SeedreamSize.svelte";

const alignFields = css({ alignItems: "start" });
const providerOption = css({
	position: "relative",
	display: "grid",
	flex: 1,
	placeItems: "center",
	minHeight: "38px",
	paddingInline: "0.25rem",
	border: "1px solid transparent",
	borderRadius: "6px",
	color: "muted",
	fontSize: "0.85rem",
	cursor: "pointer",
	_hover: { color: "accent" },
	"&:has(:checked)": {
		borderColor: "accent",
		background: "surface",
		color: "accent",
		fontWeight: 650,
		"@media (forced-colors: active)": { borderColor: "Highlight" },
	},
	"&:has(:focus-visible)": {
		outline: "3px solid {colors.accent}",
		outlineOffset: "2px",
	},
});
const providerRadio = css({
	position: "absolute",
	inset: 0,
	width: "100%",
	height: "100%",
	margin: 0,
	opacity: 0,
	cursor: "pointer",
});

let {
	eligibleProviders,
	onEdit,
	unavailableProviders,
	keepProvider = false,
	settingsHref = "/settings/providers",
	previewIndex = $bindable(),
	focusPreview,
	duplicateWarning,
	localCopies,
	referenceDraft = $bindable(),
	draft = $bindable(),
	ratioSource = $bindable(),
	validation,
}: {
	eligibleProviders: readonly SeedreamProvider[];
	onEdit: () => void;
	unavailableProviders: readonly string[];
	keepProvider?: boolean;
	settingsHref?: string;
	previewIndex: number;
	focusPreview: () => void;
	duplicateWarning: string | null;
	localCopies: LocalCopies;
	referenceDraft: ReferenceDraft;
	draft: SeedreamDraft;
	ratioSource: RatioSource;
	validation: ReturnType<typeof validateSeedreamDraft>;
} = $props();

const id = $props.id();
const ratioReference = $derived.by((): RatioInput => {
	const first = draft.references[0];
	if (!first) return { kind: "empty" };
	if (first.kind === "url") return { kind: "link" };
	const copy = localCopies.at(1);
	const owned = copy?.file === first.file ? copy : undefined;
	return { kind: "file", file: first.file, shape: owned?.shape ?? null, failed: !!owned?.failed };
});
let connectedProviders = $derived(
	releasedProviders.filter((provider) => eligibleProviders.includes(provider)),
);
const operations = $derived(
	releasedImageOperations.filter(
		(entry) =>
			entry.modelId === seedreamModel.id &&
			entry.key.provider === (draft.provider ?? releasedProviders[0]),
	),
);
const rememberedOptions = new Map<
	string,
	{ options: SeedreamDraft["options"]; source: RatioSource }
>();
let selectionStatus = $state("");

const errors = $derived(validation.ok ? {} : validation.errors);
// What Siluet does with each attached JPEG or PNG under the current setting.
const preparation = $derived(localCopies.cleaned ? "cleans" : "checks and sends unchanged");

$effect(() => {
	if (keepProvider && draft.provider) return;
	const provider =
		connectedProviders.find((candidate) => candidate === draft.provider) ??
		connectedProviders[0] ??
		null;
	if (provider !== draft.provider) untrack(() => select(provider));
});

function select(provider: SeedreamProvider | null, operation: SeedreamOperation = draft.operation) {
	const next = switchSeedreamDraft(draft, provider, operation);
	if (next === draft) return;
	if (draft.provider) {
		rememberedOptions.set(`${draft.provider}/${draft.operation}`, {
			options: { ...draft.options },
			source: ratioSource,
		});
	}
	if (provider !== draft.provider) {
		for (const saved of rememberedOptions.values()) delete saved.options.promptOptimization;
	}
	const previousOptions = rememberedOptions.get(`${provider}/${operation}`);
	if (previousOptions) next.options = { ...previousOptions.options };
	ratioSource = previousOptions?.source ?? "default";
	selectionStatus = "";
	if (draft.references.length) {
		selectionStatus =
			provider && operation === "edit"
				? "Reference images cleared. Choose them again for this request."
				: "Reference images cleared.";
	}
	previewIndex = 0;
	referenceDraft = createReferenceDraft();
	draft = next;
}

function setBackground(background: SeedreamDraft["options"]["background"]) {
	draft.options.background = background;
	if (background === "transparent") draft.options.outputFormat = "png";
}
</script>
<div class={[requestFields, alignFields]}>
	<fieldset class={requestFieldset}>
		<legend class={requestLegend}>API provider</legend>
		{#if connectedProviders.length}
			<div
				class={css({
					display: "flex",
					gap: "0.15rem",
					padding: "2px",
					border: "1px solid {colors.border}",
					borderRadius: "8px",
					background: "canvas",
				})}
			>
				{#each connectedProviders as provider (provider)}
					<label class={providerOption}>
						<input
							class={providerRadio}
							type="radio"
							name={`${id}-provider`}
							value={provider}
							checked={draft.provider === provider}
							onchange={() => select(provider)}
						>
						{providerNames[provider]}
					</label>
				{/each}
			</div>
		{/if}
		{#each unavailableProviders as reason (reason)}
			<p class={requestHelp}>{reason}</p>
		{/each}
		{#if !connectedProviders.length ||
			(draft.provider && !connectedProviders.includes(draft.provider))}
			<a class={css(requestLink)} href={settingsHref}>Open Settings</a>
		{/if}
	</fieldset>

	<div class={[requestField, requestLabel]}>
		<label for={`${id}-operation`}>Operation</label>
		<select
			class={requestControl}
			id={`${id}-operation`}
			value={draft.operation}
			onchange={(event) => {
				const value = event.currentTarget.value;
				const entry = operations.find(({ mode }) => mode === value);
				if (entry) select(draft.provider, entry.mode);
			}}
		>
			{#each operations as entry (entry.key.operation)}
				<option value={entry.mode}>{entry.label}</option>
			{/each}
		</select>
	</div>
</div>

{#if draft.operation === "edit"}
	{@const provider = draft.provider}
	{#key provider}
		<fieldset class={requestFieldset} aria-describedby={`${id}-reference-help`}>
			<legend class={requestLegend}>Reference images</legend>
			<p class={requestHelp} id={`${id}-reference-help`}>
				{#if provider}
					Queue supports 1–{referenceCap} references in order: public image URLs or local JPEG and
					PNG files that Siluet {preparation} before upload. Other formats stay available for
					offline Review ({referenceFileHelp(provider)} each).
				{:else}
					Queue needs a connected provider. For offline Review, Siluet
					{localCopies.cleaned ? "cleans a local copy of" : "checks"} each
					{referenceFileHelp(provider)} when you attach it.
				{/if}
			</p>
			{#if provider}
				<ImageReferenceGuidance
					{provider}
					autoFraming={draft.references.length > 1 && draft.options.aspectRatio === "auto"}
				/>
			{/if}
			{#if duplicateWarning}
				<p class={requestError} role="status">{duplicateWarning}</p>
			{/if}
			<ImageReferenceSlots
				{onEdit}
				{provider}
				{id}
				bind:references={draft.references}
				bind:referenceDraft
				max={referenceCap}
				bind:previewIndex
				bind:status={selectionStatus}
				{localCopies}
				{focusPreview}
			/>
		</fieldset>
	{/key}
{/if}
<p class={[requestHelp, css({ _empty: { position: "absolute" } })]} role="status">
	{selectionStatus}
</p>

<ImagePrompt
	bind:prompt={draft.prompt}
	{onEdit}
	operation={draft.operation}
	error={errors.prompt}
	hint={draft.provider === "poyo"
		? `${poyoPromptLimits.min}–${poyoPromptLimits.max.toLocaleString("en-US")} characters`
		: draft.provider === "toapis"
			? `1–${toapisPromptMax.toLocaleString("en-US")} characters`
			: undefined}
/>

{#if draft.provider}
	{#key `${draft.provider}/${draft.operation}`}
		<SeedreamSize
			{onEdit}
			reference={ratioReference}
			provider={draft.provider}
			operation={draft.operation}
			bind:source={ratioSource}
			bind:options={draft.options}
			error={errors.size}
		/>
	{/key}

	<details class={css({ minWidth: 0, borderTop: "1px solid {colors.line}" })}>
		<summary
			class={[
				requestLabel,
				css({
					width: "fit-content",
					minHeight: "44px",
					padding: "0.75rem 0",
					cursor: "pointer",
					"&::marker": { color: "accent" },
				}),
			]}
		>
			Advanced options
		</summary>
		<div class={[requestFields, alignFields]}>
			<div class={[requestField, requestLabel]}>
				<label for={`${id}-background`}>Background</label>
				<select
					class={requestControl}
					id={`${id}-background`}
					bind:value={() => draft.options.background, setBackground}
				>
					{#each seedreamBackgrounds as background (background)}
						<option value={background}>
							{background[0].toUpperCase() + background.slice(1)}
						</option>
					{/each}
				</select>
			</div>
			<div class={[requestField, requestLabel]}>
				<label for={`${id}-format`}>Output format</label>
				<select class={requestControl} id={`${id}-format`} bind:value={draft.options.outputFormat}>
					{#each seedreamFormats(draft.provider).values as format (format)}
						<option
							value={format}
							disabled={format !== "png" && draft.options.background === "transparent"}
						>
							{format.toUpperCase()}
						</option>
					{/each}
				</select>
			</div>
		</div>
		{#if draft.options.background === "transparent"}
			<p class={[requestHelp, css({ marginTop: "0.375rem" })]}>Transparency requires PNG.</p>
		{/if}
		{#if draft.provider === "toapis"}
			{#if standardPromptSupported}
				<div class={[requestField, requestLabel]}>
					<label for={`${id}-optimization`}>Prompt optimization (optional)</label>
					<select
						class={requestControl}
						id={`${id}-optimization`}
						aria-describedby={`${id}-optimization-help`}
						bind:value={draft.options.promptOptimization}
					>
						<option value={undefined}>Model default</option>
						<option value="standard">Standard</option>
					</select>
					<p id={`${id}-optimization-help`} class={requestHelp}>
						Model default leaves this option out. ToAPIs does not document the default.
					</p>
				</div>
			{/if}
			<label
				class={[
					requestLabel,
					css({ display: "flex", alignItems: "center", gap: "0.5rem", minHeight: "44px" }),
				]}
				><input
					class={css({ accentColor: "accent" })}
					type="checkbox"
					bind:checked={draft.options.watermark}
				>
				Visible watermark</label
			>
			<p class={requestHelp}>
				ToAPIs may use a fallback when your account and region are eligible. Fallback is unavailable
				in mainland China and China sales regions.
			</p>
		{/if}
	</details>
{/if}
