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
import type { QueueField, VideoComposerRow } from "#lib/shared/media-catalog/queue-row.ts";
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
const range = (min: number, max: number) =>
	Array.from({ length: max - min + 1 }, (_, index) => min + index);
// A bounded integer such as a duration is a list; an open one, such as a seed, is typed.
const listed = (field: QueueField) =>
	field.kind === "integer" &&
	!field.optional &&
	field.min !== undefined &&
	field.max !== undefined &&
	field.max - field.min <= 120;
// The page keys this component by row, so an announcement never outlives its row.
let status = $state("");

const ratioWire = "aspect_ratio";
const ratioField = $derived(
	input && row.fields.find((field) => field.wire === ratioWire && field.kind === "enum"),
);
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
	{#each row.fields.filter((field) => field.wire === "aspect_ratio") as field (field.wire)}
		<fieldset
			class={requestFieldset}
			aria-describedby={errors[field.wire] ? `${id}-${field.wire}-error` : undefined}
		>
			<legend class={requestLegend}>{sentence(fieldLabel(field.wire))}</legend>
			<div class={ratioFrame}>
				{#if field.optional}
					<label class={choice}
						><input
							type="radio"
							name={`${id}-${field.wire}`}
							value=""
							checked={options[field.wire] === undefined}
							onchange={() => enter(field, "")}
						>Model default</label
					>
				{/if}
				{#each field.values ?? [] as value (String(value))}
					<label class={choice}
						><input
							type="radio"
							name={`${id}-${field.wire}`}
							value={String(value)}
							checked={options[field.wire] === value}
							disabled={!selectableValue(row, options, field.wire, value as Value)}
							onchange={() => choose(field, value as Value)}
						>
						{optionLabel(field.wire, value as Value)}</label
					>
				{/each}
			</div>
			{#if errors[field.wire]}
				<p class={requestError} id={`${id}-${field.wire}-error`} role="status">
					{errors[field.wire]}
				</p>
			{/if}
		</fieldset>
	{/each}
	<div class={requestFields}>
		{#each row.fields.filter((field) => field.wire !== "aspect_ratio") as field (field.wire)}
			{#if field.kind === "enum" || listed(field)}
				{@const values =
					field.kind === "enum" ? (field.values ?? []) : range(field.min ?? 0, field.max ?? 0)}
				<div class={[requestField, requestLabel]}>
					<label for={`${id}-${field.wire}`}
						>{sentence(fieldLabel(field.wire))}{field.wire === "duration"
							? " (seconds)"
							: field.wire === "size" &&
									field.values?.every((value) => /^\d+:\d+$/.test(String(value)))
								? " (aspect ratio)"
								: ""}</label
					>
					<select
						class={requestControl}
						id={`${id}-${field.wire}`}
						value={String(options[field.wire] ?? "")}
						disabled={field.wire === "metadata.audio_type" && options.audio !== true}
						aria-invalid={!!errors[field.wire]}
						onchange={(event) => {
							const select = event.currentTarget;
							// A forced disabled choice leaves the draft unchanged, so restore the DOM too.
							if (select.selectedOptions[0]?.disabled) {
								select.value = String(options[field.wire] ?? "");
								return;
							}
							if (field.optional && select.value === "") return enter(field, "");
							const value = values.find((offered) => String(offered) === select.value);
							if (value !== undefined) choose(field, value as Value);
						}}
					>
						{#if field.optional}
							<option value="">Leave unset{field.omitted ? ` (${field.omitted})` : ""}</option>
						{/if}
						{#each values as value (String(value))}
							<option
								value={String(value)}
								disabled={(guidance && field.wire === "duration" && Number(value) > 15) ||
									!selectableValue(row, options, field.wire, value as Value)}
							>
								{optionLabel(field.wire, value as Value)}
							</option>
						{/each}
					</select>
					{#if errors[field.wire]}
						<p class={requestError} role="status">{errors[field.wire]}</p>
					{/if}
				</div>
			{:else if field.kind === "boolean" && field.optional}
				<div class={[requestField, requestLabel]}>
					<label for={`${id}-${field.wire}`}>{sentence(fieldLabel(field.wire))}</label>
					<select
						class={requestControl}
						id={`${id}-${field.wire}`}
						value={Object.hasOwn(options, field.wire) ? String(options[field.wire]) : "unset"}
						aria-invalid={!!errors[field.wire]}
						aria-describedby={errors[field.wire] ? `${id}-${field.wire}-error` : undefined}
						onchange={(event) => {
							const value = event.currentTarget.value;
							if (value === "unset") {
								const { [field.wire]: _removed, ...rest } = options;
								options = rest;
							} else options = { ...options, [field.wire]: value === "true" };
						}}
					>
						<option value="unset">Leave unset</option>
						<option value="true">On</option>
						<option value="false">Off</option>
					</select>
					{#if errors[field.wire]}
						<p class={requestError} id={`${id}-${field.wire}-error`} role="status">
							{errors[field.wire]}
						</p>
					{/if}
				</div>
			{:else if field.kind === "boolean"}
				<!-- A switch another choice refuses is disabled with the reason, as a refused option is (H3 Max's watermark at 1080P). -->
				{@const refused = refusalReason(row, options, field.wire, !options[field.wire])}
				{@const note = errors[field.wire] ?? refused}
				{#snippet toggle()}
					<label class={[requestLabel, choice]}
						><input
							class={css({ accentColor: "accent" })}
							type="checkbox"
							checked={options[field.wire] === true}
							disabled={!!refused}
							aria-invalid={!!errors[field.wire]}
							aria-describedby={note ? `${id}-${field.wire}-note` : undefined}
							onchange={(event) => choose(field, event.currentTarget.checked)}
						>
						{sentence(fieldLabel(field.wire))}</label
					>
				{/snippet}
				{#if note}
					<div class={requestField}>
						{@render toggle()}
						<p
							class={errors[field.wire] ? requestError : requestHelp}
							id={`${id}-${field.wire}-note`}
							role={errors[field.wire] ? "status" : undefined}
						>
							{note}
						</p>
					</div>
				{:else}
					{@render toggle()}
				{/if}
			{:else}
				<div class={[requestField, requestLabel]}>
					<label for={`${id}-${field.wire}`}
						>{sentence(fieldLabel(field.wire))}{field.optional ? " (optional)" : ""}</label
					>
					{#if field.kind === "free-text"}
						<textarea
							class={requestControl}
							id={`${id}-${field.wire}`}
							rows="2"
							autocomplete="off"
							value={String(options[field.wire] ?? "")}
							aria-invalid={!!errors[field.wire]}
							aria-describedby={errors[field.wire]
								? `${id}-${field.wire}-error`
								: field.optional
									? `${id}-${field.wire}-hint`
									: undefined}
							oninput={(event) => enter(field, event.currentTarget.value)}
						></textarea>
					{:else}
						<input
							class={requestControl}
							id={`${id}-${field.wire}`}
							inputmode={field.kind === "number"
								? "decimal"
								: field.min === undefined || field.min < 0
									? "text"
									: "numeric"}
							autocomplete="off"
							value={decimalText[field.wire] ?? String(options[field.wire] ?? "")}
							aria-invalid={!!errors[field.wire]}
							aria-describedby={errors[field.wire]
								? `${id}-${field.wire}-error`
								: field.optional
									? `${id}-${field.wire}-hint`
									: undefined}
							oninput={(event) => enter(field, event.currentTarget.value)}
						>
					{/if}
					{#if errors[field.wire]}
						<p class={requestError} id={`${id}-${field.wire}-error`} role="status">
							{errors[field.wire]}
						</p>
					{:else if field.optional}
						<p class={requestHelp} id={`${id}-${field.wire}-hint`}>
							{field.kind === "number"
								? `From ${field.min} to ${field.max} inclusive. Leave blank to omit (${field.omitted}).`
								: (field.omitted ??
									boundedSeedHint(field) ??
									`Leave empty to let ${providerNames[row.key.provider]} choose.`)}
						</p>
					{/if}
				</div>
			{/if}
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
