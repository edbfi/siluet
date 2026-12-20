<script lang="ts">
import type { SeedreamDraft, SeedreamOperation } from "#lib/shared/image-studio/seedream.ts";
import {
	poyoAspectRatios,
	type SeedreamProvider,
	seedream3kSquareDefault,
	seedreamResolutions,
	toapisSeedreamResolutions,
} from "#lib/shared/image-studio/seedream-options.ts";
import {
	closestValue,
	linkShapeLine,
	type RatioInput,
	type RatioSource,
} from "#lib/shared/media-catalog/ratio-match.ts";
import { css } from "#styled-system/css";
import { RatioFollower } from "../media-catalog/ratio-follower.svelte.ts";
import {
	requestControl,
	requestError,
	requestField,
	requestFields,
	requestFieldset,
	requestHelp,
	requestLabel,
	requestLegend,
} from "../studio/request-styles.ts";
import ImageSelect, { ratioChoices } from "./ImageSelect.svelte";

const framingButton = {
	display: "grid",
	placeItems: "center",
	minWidth: "2.85rem",
	minHeight: "3.65rem",
	padding: "0.25rem 0.32rem 0.32rem",
	border: "1px solid {colors.border}",
	borderRadius: "8px",
	background: "surface",
	color: "muted",
	fontSize: "0.75rem",
	fontWeight: 650,
	fontVariantNumeric: "tabular-nums",
	lineHeight: 1.1,
	_hover: { borderColor: "accent", color: "accent" },
	_pressed: {
		borderColor: "accent",
		color: "accent",
		background: "color-mix(in srgb, {colors.accent} 8%, {colors.surface})",
		"@media (forced-colors: active)": { borderColor: "Highlight", textDecoration: "underline" },
	},
} as const;
const ratioButton = css(framingButton, { gridTemplateRows: "32px auto" });
const followReferencesButton = css(framingButton, {
	gridTemplateRows: "1fr",
	maxWidth: "5.7rem",
	paddingInline: "0.65rem",
});
const frame = css({
	width: "var(--frame-width)",
	height: "var(--frame-height)",
	border: "1px solid currentColor",
	borderRadius: "1px",
});

let {
	provider,
	operation,
	options = $bindable(),
	onEdit,
	source = $bindable(),
	reference,
	error,
}: {
	provider: SeedreamProvider;
	operation: SeedreamOperation;
	options: SeedreamDraft["options"];
	onEdit: () => void;
	source: RatioSource;
	reference?: RatioInput;
	error?: string;
} = $props();

const id = $props.id();
let status = $state("");
const ratio = new RatioFollower({
	role: "reference 1",
	label: () => "aspect ratio",
	input: () =>
		provider === "toapis" &&
		operation === "edit" &&
		(options.sizeMode === "tier" || options.sizeMode === "resolution")
			? reference
			: undefined,
	source: () => source,
	setSource: (value) => {
		source = value;
	},
	value: () => options.toapisRatio,
	set: (value) => {
		options.toapisRatio = poyoAspectRatios.find((ratio) => ratio === value);
	},
	target: (shape) => ({
		value: closestValue(poyoAspectRatios, shape, undefined, () => true),
		matched: true,
	}),
	follows: () => false,
	revert: () => {
		options.toapisRatio = undefined;
	},
	announce: (text) => {
		status = text;
	},
});
function setMode(mode: SeedreamDraft["options"]["sizeMode"]) {
	options.sizeMode = mode;
	if (mode === "pixels") options.toapisRatio = undefined;
	if (mode === "preset") options.toapisRatio ??= "1:1";
}
function pickRatio(ratio: SeedreamDraft["options"]["aspectRatio"]) {
	if (options.aspectRatio === ratio) return;
	onEdit();
	options.aspectRatio = ratio;
}

const pixelDimensions = ["width", "height"] as const;
const poyoPresets = poyoAspectRatios.map((ratio) => ({ ratio }));
const toapisPresets = [
	{ ratio: "1:1", width: 2048, height: 2048 },
	{ ratio: "4:3", width: 2304, height: 1728 },
	{ ratio: "3:4", width: 1728, height: 2304 },
	{ ratio: "16:9", width: 2560, height: 1440 },
	{ ratio: "9:16", width: 1440, height: 2560 },
] as const;

type Preset = (typeof poyoPresets)[number] | (typeof toapisPresets)[number];

function selected(preset: Preset) {
	if (!("width" in preset)) return options.aspectRatio === preset.ratio;
	return (
		!error &&
		options.sizeMode === "pixels" &&
		!!options.width &&
		!!options.height &&
		options.width * preset.height === options.height * preset.width
	);
}

function pickPreset(preset: Preset) {
	if (!("width" in preset)) return pickRatio(preset.ratio);
	const { width, height } = preset;
	if (
		options.sizeMode === "pixels" &&
		options.width === width &&
		options.height === height &&
		options.toapisRatio === undefined
	)
		return;
	onEdit();
	options = { ...options, sizeMode: "pixels", width, height, toapisRatio: undefined };
}

function frameDimensions(ratio: string) {
	const [width, height] = ratio.split(":").map(Number);
	const scale = 31 / Math.max(width, height);
	return { width: `${width * scale}px`, height: `${height * scale}px` };
}
const linkLine = $derived(
	provider === "toapis" &&
		reference?.kind === "link" &&
		(options.sizeMode === "tier" || options.sizeMode === "resolution")
		? linkShapeLine("reference 1", "aspect ratio")
		: "",
);
</script>

<div class={css({ display: "grid", gap: "0.75rem" })}>
	<fieldset class={requestFieldset}>
		<legend class={requestLegend}>
			{provider === "poyo" ? "Aspect ratio" : "Framing presets"}
		</legend>
		<div class={css({ display: "flex", flexWrap: "wrap", gap: "0.375rem" })}>
			{#each provider === "poyo" ? poyoPresets : toapisPresets as preset (preset.ratio)}
				{@const dimensions = frameDimensions(preset.ratio)}
				<button
					class={ratioButton}
					type="button"
					aria-pressed={selected(preset)}
					onclick={() => pickPreset(preset)}
				>
					<span
						class={frame}
						style:--frame-width={dimensions.width}
						style:--frame-height={dimensions.height}
						aria-hidden="true"
					></span>{preset.ratio}
				</button>
			{/each}
			{#if provider === "poyo" && operation === "edit"}
				<button
					class={followReferencesButton}
					type="button"
					aria-pressed={options.aspectRatio === "auto"}
					onclick={() => pickRatio("auto")}
				>
					Follow references
				</button>
			{/if}
		</div>
	</fieldset>

	<div class={requestFields}>
		{#if provider === "toapis"}
			<ImageSelect
				label="Size mode"
				value={options.sizeMode}
				compact={false}
				choices={[
					{ value: "tier", label: "Resolution tier" },
					{ value: "resolution", label: "Resolution and aspect ratio" },
					{ value: "preset", label: "Preset ratio at 2K" },
					{ value: "pixels", label: "Exact dimensions" },
				] as const}
				onchange={setMode}
			/>
		{/if}
		{#if provider === "poyo" || options.sizeMode === "tier" || options.sizeMode === "resolution"}
			<ImageSelect
				label="Resolution"
				value={options.resolution}
				compact={false}
				choices={(provider === "toapis" ? toapisSeedreamResolutions : seedreamResolutions).map(
					(value) => ({
						value,
						label: value,
					}),
				)}
				onchange={(resolution) => (options.resolution = resolution)}
			/>
		{/if}
	</div>
	{#if provider === "toapis"}
		{#if options.sizeMode === "pixels"}
			<div class={requestFields}>
				{#each pixelDimensions as dimension}
					<label class={[requestField, requestLabel]}>
						{dimension === "width" ? "Width" : "Height"} (px)
						<input
							class={requestControl}
							type="number"
							min="1"
							step="1"
							bind:value={options[dimension]}
							aria-invalid={!!error}
							aria-describedby={`${id}-dimensions`}
						>
					</label>
				{/each}
			</div>
			<p class={error ? requestError : requestHelp} id={`${id}-dimensions`}>
				{error ?? "921,600–8,294,400 pixels total. Ratio from 1:16 to 16:1."}
			</p>
		{:else}
			<ImageSelect
				id={`${id}-toapis-ratio`}
				label="Aspect ratio"
				value={options.toapisRatio ?? ""}
				choices={ratioChoices(
					poyoAspectRatios,
					options.sizeMode === "preset" ? undefined : "Model default",
				)}
				onchange={(value) => {
					ratio.pick();
					options.toapisRatio = value || undefined;
				}}
			/>
			{#if linkLine}
				<p class={requestHelp}>{linkLine}</p>
			{/if}
			{#if options.sizeMode === "tier" &&
				options.resolution === "3K" &&
				options.toapisRatio === undefined}
				<p class={requestHelp}>{seedream3kSquareDefault}</p>
			{/if}
			{#if ratio.notice}
				<p class={requestHelp}>{ratio.notice.text}</p>
				<button
					type="button"
					class={requestControl}
					onclick={() => {
						onEdit();
						ratio.match();
						document.getElementById(`${id}-toapis-ratio`)?.focus();
					}}
				>
					{ratio.notice.button}
				</button>
			{/if}
			<p class={requestHelp} role="status">{status}</p>
		{/if}
	{/if}
</div>
