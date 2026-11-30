<script lang="ts">
import {
	requestControl,
	requestError,
	requestField,
	requestFields,
	requestFieldset,
	requestHelp,
	requestLabel,
	requestLegend,
} from "#lib/components/image-studio/request-styles.ts";
import { fieldLabel } from "#lib/shared/image-studio/derived.ts";
import type { QueueField } from "#lib/shared/media-catalog/queue-row.ts";
import type { VideoComposerRow } from "#lib/shared/media-catalog/video-queue.ts";
import {
	chooseVideoOption,
	frameValueLabel,
	selectableValue,
} from "#lib/shared/video-studio/derived-video.ts";
import { css } from "#styled-system/css";

type Value = string | number | boolean;
let {
	row,
	options = $bindable(),
	errors = {},
}: {
	row: VideoComposerRow;
	/** One value per field the row sends; an empty optional field is left out. */
	options: Record<string, Value>;
	errors?: Partial<Record<string, string>>;
} = $props();
const id = $props.id();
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
// An announcement belongs to the row it was made on, so another row starts silent.
let announced = $state.raw<{ row: VideoComposerRow; text: string } | null>(null);
const status = $derived(announced?.row === row ? announced.text : "");

/** Sets one field; a frame field the choice leaves on a held cell moves and is announced. */
function choose(field: QueueField, value: Value) {
	const chosen = chooseVideoOption(row, options, field.wire, value);
	options = chosen.options;
	const text = chosen.changes
		.map(
			(change) =>
				`${sentence(fieldLabel(change.wire))} changed from ${frameValueLabel(change.wire, change.from)} to ${frameValueLabel(change.wire, change.to)}, which this model offers with ${frameValueLabel(field.wire, value)}.`,
		)
		.join(" ");
	announced = { row, text };
}
/** An optional field left empty is left out of the request. */
function enter(field: QueueField, text: string) {
	const { [field.wire]: _previous, ...rest } = options;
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
						{frameValueLabel(field.wire, value as Value)}</label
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
							: ""}</label
					>
					<select
						class={requestControl}
						id={`${id}-${field.wire}`}
						value={String(options[field.wire] ?? "")}
						aria-invalid={!!errors[field.wire]}
						onchange={(event) => {
							const value = values.find((offered) => String(offered) === event.currentTarget.value);
							if (value !== undefined) choose(field, value as Value);
						}}
					>
						{#each values as value (String(value))}
							<option
								value={String(value)}
								disabled={!selectableValue(row, options, field.wire, value as Value)}
							>
								{frameValueLabel(field.wire, value as Value)}
							</option>
						{/each}
					</select>
					{#if errors[field.wire]}
						<p class={requestError} role="status">{errors[field.wire]}</p>
					{/if}
				</div>
			{:else if field.kind === "boolean"}
				<label class={[requestLabel, choice]}
					><input
						class={css({ accentColor: "accent" })}
						type="checkbox"
						checked={options[field.wire] === true}
						onchange={(event) =>
							(options = { ...options, [field.wire]: event.currentTarget.checked })}
					>
					{sentence(fieldLabel(field.wire))}</label
				>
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
							oninput={(event) => enter(field, event.currentTarget.value)}
						></textarea>
					{:else}
						<input
							class={requestControl}
							id={`${id}-${field.wire}`}
							inputmode="numeric"
							autocomplete="off"
							value={String(options[field.wire] ?? "")}
							aria-invalid={!!errors[field.wire]}
							oninput={(event) => enter(field, event.currentTarget.value)}
						>
					{/if}
					{#if errors[field.wire]}
						<p class={requestError} role="status">{errors[field.wire]}</p>
					{:else if field.optional}
						<p class={requestHelp}>Leave empty to let Poyo.ai choose.</p>
					{/if}
				</div>
			{/if}
		{/each}
	</div>
	<p class={[requestHelp, css({ _empty: { position: "absolute" } })]} role="status">{status}</p>
</div>
