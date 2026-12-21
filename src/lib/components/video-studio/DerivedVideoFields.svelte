<script lang="ts">
import { tick, untrack } from "svelte";
import { RatioFollower } from "#lib/components/media-catalog/ratio-follower.svelte.ts";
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
} from "#lib/components/studio/request-styles.ts";
import { decimalOption } from "#lib/shared/image-studio/decimal.ts";
import { fieldLabel } from "#lib/shared/image-studio/derived.ts";
import {
	type QueueField,
	sameQueueKey,
	type VideoComposerRow,
} from "#lib/shared/media-catalog/queue-row.ts";
import {
	linkShapeLine,
	type RatioInput,
	type RatioRole,
	type RatioSource,
} from "#lib/shared/media-catalog/ratio-match.ts";
import { providerNames } from "#lib/shared/providers/connections.ts";
import {
	boundedSeedHint,
	chooseVideoOption,
	followsVideoInput,
	frameValueLabel,
	refusalReason,
	selectableValue,
	videoChangeAnnouncement,
	videoRatioFor,
} from "#lib/shared/video-studio/derived-video.ts";
import { happyWanPairKey } from "#lib/shared/video-studio/happywan-pair.ts";
import { isKling45 } from "#lib/shared/video-studio/kling45.ts";
import { css } from "#styled-system/css";

type Value = string | number | boolean;
function optionLabel(wire: string, value: Value) {
	return wire === "resolution" && value === "480p" && isKling45(row.key)
		? "480p Draft"
		: frameValueLabel(wire, value);
}
let {
	row,
	guidance = false,
	onchange,
	options = $bindable(),
	ratioSource = $bindable("default"),
	input,
	role = "the starting frame",
	errors = {},
}: {
	row: VideoComposerRow;
	guidance?: boolean;
	onchange: () => void;
	/** One value per field the row sends; an empty optional field is left out. */
	options: Record<string, Value>;
	/** Where the aspect ratio came from (G15): the preselect, the matcher or the creator. */
	ratioSource?: RatioSource;
	/** A frame row's starting frame, which its aspect ratio follows (G15). */
	input?: RatioInput;
	role?: RatioRole;
	errors?: Partial<Record<string, string>>;
} = $props();
const id = $props.id();
/**
 * Match removes its own button, so focus moves to the ratio it checked (WCAG 2.4.3).
 */
async function useMatch() {
	ratio.match();
	onchange();
	await tick();
	const checked = document.querySelector<HTMLInputElement>(
		`input[name="${CSS.escape(`${id}-${ratioWire}`)}"]:checked`,
	);
	checked?.focus();
}
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
// A short bounded integer is a list. A seed or other open integer is typed.
function choices(field: QueueField) {
	const { kind, min, max } = field;
	if (kind === "enum") return (field.values ?? []) as readonly Value[];
	if (kind === "boolean" && field.optional) return [true, false];
	if (
		kind === "integer" &&
		!field.optional &&
		min !== undefined &&
		max !== undefined &&
		max - min <= 120
	)
		return Array.from({ length: max - min + 1 }, (_, index) => min + index);
}
function label(field: QueueField, listed: boolean) {
	const name = sentence(fieldLabel(field.wire));
	if (!listed) return field.optional ? `${name} (optional)` : name;
	if (field.wire === "duration") return `${name} (seconds)`;
	if (field.wire === "size" && field.values?.every((value) => /^\d+:\d+$/.test(String(value))))
		return `${name} (aspect ratio)`;
	return name;
}
function hint(field: QueueField) {
	return field.kind === "number"
		? `From ${field.min} to ${field.max} inclusive. Leave blank to omit (${field.omitted}).`
		: (field.omitted ??
				boundedSeedHint(field) ??
				`Leave empty to let ${providerNames[row.key.provider]} choose.`);
}
// The page keys this component by row, so an announcement never outlives its row.
let status = $state("");

const ratioWire = "aspect_ratio";
const aspect = $derived(row.fields.find((field) => field.wire === ratioWire));
const ratioField = $derived(input && aspect?.kind === "enum" ? aspect : undefined);
const follows = (value: unknown) => followsVideoInput(row, value);
const ratio = new RatioFollower({
	role: untrack(() => role),
	label: () => fieldLabel(ratioWire),
	input: () => (ratioField ? input : undefined),
	source: () => ratioSource,
	setSource: (source) => {
		ratioSource = source;
	},
	value: () => options[ratioWire],
	set: (value) => {
		if (value === undefined) {
			if (ratioField) enter(ratioField, "");
		} else options = { ...options, [ratioWire]: value as Value };
	},
	target: (shape) => {
		const value = follows(undefined) ? undefined : videoRatioFor(row, options, shape);
		return value === null ? null : { value, matched: true };
	},
	follows,
	revert: () => {
		const preselect = ratioField?.preselect;
		if (preselect !== undefined)
			options = chooseVideoOption(row, options, ratioWire, preselect as Value).options;
	},
	announce: (text) => {
		status = text;
	},
	show: (value) => frameValueLabel(ratioWire, value as Value),
});
// The status line on a closest-ratio row whose starting frame is a link.
const linkLine = $derived(
	ratioField &&
		!follows(undefined) &&
		input?.kind === "link" &&
		!ratioField.values?.some(
			(value) => follows(value) && selectableValue(row, options, ratioWire, value as Value),
		)
		? linkShapeLine(role, fieldLabel(ratioWire))
		: "",
);

/** Sets one field; a frame field the choice leaves on a held cell moves and is announced. */
function choose(field: QueueField, value: Value) {
	if (ratioField && field.wire === ratioWire) ratio.pick();
	// A ratio that is not the creator's follows the starting frame after any other choice.
	const shape = ratioField && field.wire !== ratioWire ? ratio.matching?.shape : null;
	const match = shape ? { wire: ratioWire, shape } : undefined;
	const chosen = chooseVideoOption(row, options, field.wire, value, match);
	options = chosen.options;
	// After the new options are set, so the follower reads the tier the choice left.
	if (match) ratio.rematched();
	status = videoChangeAnnouncement(chosen.changes, field.wire, value);
}
const decimalText = $state<Record<string, string>>({});
/** An optional field left empty is left out of the request. */
function enter(field: QueueField, text: string) {
	if (field.follows === "omit") {
		ratioSource = "default";
		status = "";
	}
	const { [field.wire]: _previous, ...rest } = options;
	if (field.kind === "number") {
		decimalText[field.wire] = text;
		const decimal = decimalOption(text.trim());
		options = decimal === undefined ? rest : { ...rest, [field.wire]: decimal };
		return;
	}
	const trimmed = field.kind === "free-text" ? text : text.trim();
	if (trimmed === "") options = rest;
	else
		options = {
			...rest,
			[field.wire]: field.kind === "integer" && /^-?\d+$/.test(trimmed) ? Number(trimmed) : trimmed,
		};
}
const ratioFrame = css({ display: "flex", flexWrap: "wrap", gap: "0.25rem 1rem" });
const choice = css({
	display: "inline-flex",
	alignItems: "center",
	gap: "0.4rem",
	minHeight: "44px",
});
</script>
<div class={css({ display: "grid", gap: "1rem" })} data-derived-video-fields>
	{#if aspect}
		{@const field = aspect}
		{@const name = `${id}-${ratioWire}`}
		{@const error = errors[ratioWire]}
		{@const values = (field.values ?? []) as readonly Value[]}
		<fieldset class={requestFieldset} aria-describedby={error ? `${name}-error` : undefined}>
			<legend class={requestLegend}>{sentence(fieldLabel(ratioWire))}</legend>
			<div class={ratioFrame}>
				{#each field.optional ? [undefined, ...values] : values as value (value)}
					<label class={choice}
						><input
							type="radio"
							{name}
							value={String(value ?? "")}
							checked={options[ratioWire] === value}
							disabled={value !== undefined && !selectableValue(row, options, ratioWire, value)}
							onchange={() => (value === undefined ? enter(field, "") : choose(field, value))}
						>
						{value === undefined ? "Model default" : optionLabel(ratioWire, value)}</label
					>
				{/each}
			</div>
			{#if error}
				<p class={requestError} id={`${name}-error`} role="status">{error}</p>
			{/if}
		</fieldset>
	{/if}
	<div class={requestFields}>
		{#each row.fields.filter((field) => field.wire !== ratioWire) as field (field.wire)}
			{@const wire = field.wire}
			{@const controlId = `${id}-${wire}`}
			{@const error = errors[wire]}
			{@const lastFrame = wire === "return_last_frame" && sameQueueKey(row.key, happyWanPairKey)}
			{@const checkbox = field.kind === "boolean" && (!field.optional || lastFrame)}
			{@const values = choices(field)}
			<!-- A disabled switch explains which setting prevents the change. -->
			{@const refused = checkbox ? refusalReason(row, options, wire, !options[wire]) : undefined}
			{@const note = error ?? refused ?? (!values && field.optional ? hint(field) : undefined)}
			{@const described = note
				? `${controlId}-${checkbox ? "note" : error ? "error" : "hint"}`
				: undefined}
			<div class={[requestField, requestLabel]}>
				{#if checkbox}
					<label class={choice}
						><input
							class={css({ accentColor: "accent" })}
							type="checkbox"
							checked={options[wire] === true}
							disabled={!!refused}
							aria-invalid={!!error}
							aria-describedby={described}
							onchange={(event) =>
								lastFrame && !event.currentTarget.checked
									? enter(field, "")
									: choose(field, event.currentTarget.checked)}
						>
						{lastFrame ? "Save last frame as JPEG" : sentence(fieldLabel(wire))}</label
					>
				{:else}
					<label for={controlId}>{label(field, !!values)}</label>
					{#if values}
						{@const toggle = field.kind === "boolean"}
						{@const unset = toggle ? "unset" : ""}
						{@const selected = String(options[wire] ?? unset)}
						<select
							class={requestControl}
							id={controlId}
							value={selected}
							disabled={wire === "metadata.audio_type" && options.audio !== true}
							aria-invalid={!!error}
							aria-describedby={described}
							onchange={(event) => {
								const select = event.currentTarget;
								// A forced disabled choice leaves the draft unchanged, so restore the DOM too.
								if (select.selectedOptions[0]?.disabled) {
									select.value = selected;
									return;
								}
								if (field.optional && select.value === unset) return enter(field, "");
								const value = values.find((offered) => String(offered) === select.value);
								if (value === undefined) return;
								if (toggle) options = { ...options, [wire]: value };
								else choose(field, value);
							}}
						>
							{#if field.optional}
								<option value={unset}>
									{wire === "tools" ? "Model default" : "Leave unset"}{!toggle && field.omitted
										? ` (${field.omitted})`
										: ""}
								</option>
							{/if}
							{#each values as value (String(value))}
								<option
									value={String(value)}
									disabled={!toggle &&
										((guidance && wire === "duration" && Number(value) > 15) ||
											!selectableValue(row, options, wire, value))}
								>
									{toggle ? (value ? "On" : "Off") : optionLabel(wire, value)}
								</option>
							{/each}
						</select>
					{:else if field.kind === "free-text"}
						<textarea
							class={requestControl}
							id={controlId}
							rows="2"
							autocomplete="off"
							value={String(options[wire] ?? "")}
							aria-invalid={!!error}
							aria-describedby={described}
							oninput={(event) => enter(field, event.currentTarget.value)}
						></textarea>
					{:else}
						<input
							class={requestControl}
							id={controlId}
							inputmode={field.kind === "number"
								? "decimal"
								: field.min === undefined || field.min < 0
									? "text"
									: "numeric"}
							autocomplete="off"
							value={decimalText[wire] ?? String(options[wire] ?? "")}
							aria-invalid={!!error}
							aria-describedby={described}
							oninput={(event) => enter(field, event.currentTarget.value)}
						>
					{/if}
				{/if}
				{#if note}
					<p
						id={described}
						class={error ? requestError : requestHelp}
						role={error ? "status" : undefined}
					>
						{note}
					</p>
				{/if}
			</div>
		{/each}
	</div>
	<p class={[requestHelp, css({ _empty: { position: "absolute" } })]} role="status">{status}</p>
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
</div>
