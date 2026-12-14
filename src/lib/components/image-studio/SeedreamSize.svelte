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

const toapisPresets = [
	{ ratio: "1:1", width: 2048, height: 2048 },
	{ ratio: "4:3", width: 2304, height: 1728 },
	{ ratio: "3:4", width: 1728, height: 2304 },
	{ ratio: "16:9", width: 2560, height: 1440 },
	{ ratio: "9:16", width: 1440, height: 2560 },
] as const;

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
			{#if provider === "poyo"}
				{#each poyoAspectRatios as ratio (ratio)}
					{@const dimensions = frameDimensions(ratio)}
					<button
						class={ratioButton}
						type="button"
						aria-pressed={options.aspectRatio === ratio}
						onclick={() => pickRatio(ratio)}
					>
						<span
							class={frame}
							style:--frame-width={dimensions.width}
							style:--frame-height={dimensions.height}
							aria-hidden="true"
						></span>{ratio}
					</button>
				{/each}
				{#if operation === "edit"}
					<button
						class={followReferencesButton}
						type="button"
						aria-pressed={options.aspectRatio === "auto"}
						onclick={() => pickRatio("auto")}
					>
						Follow references
					</button>
				{/if}
			{:else}
				{#each toapisPresets as { ratio, width, height } (ratio)}
					{@const dimensions = frameDimensions(ratio)}
					<button
						class={ratioButton}
						type="button"
						aria-pressed={!error &&
							options.sizeMode === "pixels" &&
							!!options.width &&
							!!options.height &&
							options.width * height === options.height * width}
						onclick={() => {
							if (
								options.sizeMode === "pixels" &&
								options.width === width &&
								options.height === height &&
								options.toapisRatio === undefined
							)
								return;
							onEdit();
							options = { ...options, sizeMode: "pixels", width, height, toapisRatio: undefined };
						}}
					>
						<span
							class={frame}
							style:--frame-width={dimensions.width}
							style:--frame-height={dimensions.height}
							aria-hidden="true"
						></span>{ratio}
					</button>
				{/each}
			{/if}
		</div>
	</fieldset>

	<div class={requestFields}>
		{#if provider === "toapis"}
			<div class={requestField}>
				<label class={requestLabel} for={`${id}-size-mode`}>Size mode</label>
				<select
					class={requestControl}
					id={`${id}-size-mode`}
					value={options.sizeMode}
					onchange={(event) =>
						setMode(event.currentTarget.value as SeedreamDraft["options"]["sizeMode"])}
				>
					<option value="tier">Resolution tier</option>
					<option value="resolution">Resolution and aspect ratio</option>
					<option value="preset">Preset ratio at 2K</option>
					<option value="pixels">Exact dimensions</option>
				</select>
			</div>
		{/if}
		{#if provider === "poyo" || options.sizeMode === "tier" || options.sizeMode === "resolution"}
			<div class={requestField}>
				<label class={requestLabel} for={`${id}-resolution`}>Resolution</label>
				<select class={requestControl} id={`${id}-resolution`} bind:value={options.resolution}>
					{#each provider === "toapis"
						? toapisSeedreamResolutions
						: seedreamResolutions as resolution (resolution)}
						<option value={resolution}>{resolution}</option>
					{/each}
				</select>
			</div>
		{/if}
	</div>
	{#if provider === "toapis"}
		{#if options.sizeMode === "pixels"}
			<div class={requestFields}>
				<label class={[requestField, requestLabel]}>
					Width (px)
					<input
						class={requestControl}
						type="number"
						min="1"
						step="1"
						bind:value={options.width}
						aria-invalid={!!error}
						aria-describedby={`${id}-dimensions`}
					>
				</label>
				<label class={[requestField, requestLabel]}>
					Height (px)
					<input
						class={requestControl}
						type="number"
						min="1"
						step="1"
						bind:value={options.height}
						aria-invalid={!!error}
						aria-describedby={`${id}-dimensions`}
					>
				</label>
			</div>
			<p class={error ? requestError : requestHelp} id={`${id}-dimensions`}>
				{error ?? "921,600–8,294,400 pixels total. Ratio from 1:16 to 16:1."}
			</p>
		{:else}
			<label class={[requestField, requestLabel]} for={`${id}-toapis-ratio`}
				>Aspect ratio
				<select
					class={requestControl}
					id={`${id}-toapis-ratio`}
					value={options.toapisRatio ?? ""}
					onchange={(event) => {
						ratio.pick();
						options.toapisRatio = poyoAspectRatios.find(
							(value) => value === event.currentTarget.value,
						);
					}}
				>
					{#if options.sizeMode !== "preset"}
						<option value="">Model default</option>
					{/if}
					{#each poyoAspectRatios as offered (offered)}
						<option value={offered}>{offered}</option>
					{/each}
				</select>
			</label>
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
