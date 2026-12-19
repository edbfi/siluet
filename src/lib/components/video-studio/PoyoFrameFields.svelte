<script lang="ts">
import LocalCopyProgress from "#lib/components/studio/LocalCopyProgress.svelte";
import type { LocalCopies } from "#lib/components/studio/local-copy.svelte.ts";
import {
	referenceAction,
	requestControl,
	requestField,
	requestFieldset,
	requestLabel,
	requestLegend,
} from "#lib/components/studio/request-styles.ts";
import * as style from "#lib/components/studio/review-styles.ts";
import { checkReferenceFile, referenceFileAccept } from "#lib/shared/image-studio/references.ts";
import { localImageLimitRefusal } from "#lib/shared/media-staging/limits.ts";
import { css } from "#styled-system/css";

// A Poyo.ai frame row's slots (G8, G8c): each frame is a public link or, where the row takes local
// frames, a local JPEG or PNG that Siluet prepares and uploads to Poyo.ai's file service. The ending
// frame may reuse the starting frame's file, which then uploads once.
let {
	roles,
	onchange,
	values = $bindable(),
	files = $bindable(),
	errors,
	labels,
	hints,
	note,
	copies,
	local,
	limitNote,
}: {
	roles: readonly ("start" | "end")[];
	onchange: () => void;
	values: Record<string, string>;
	files: Record<string, File | null>;
	errors: Partial<Record<string, string>>;
	labels: Readonly<Record<string, string>>;
	hints: Readonly<Record<string, string>>;
	note: string;
	copies: LocalCopies;
	/** The row takes local frames; without it each frame is a link only. */
	local: boolean;
	/** The limit sentences for the current model, shown before a file is chosen. */
	limitNote: string;
} = $props();

const id = $props.id();
let refusal = $state<Record<string, string>>({});
const fileRow = css({
	minWidth: 0,
	display: "flex",
	flexWrap: "wrap",
	alignItems: "center",
	gap: "0 0.75rem",
});
const fileName = css({ minWidth: 0, overflowWrap: "anywhere" });

async function choose(role: string, event: Event & { currentTarget: HTMLInputElement }) {
	const file = event.currentTarget.files?.[0];
	event.currentTarget.value = "";
	if (!file) return;
	const problem = await checkReferenceFile(null, file);
	// A file over the preparation limit also hears this model's upload limit.
	const limited = problem === localImageLimitRefusal.join(" ");
	refusal = { ...refusal, [role]: problem ? (limited ? `${problem} ${limitNote}` : problem) : "" };
	if (problem) return;
	files = { ...files, [role]: file };
	values = { ...values, [role]: "" };
}
function remove(role: string) {
	files = { ...files, [role]: null };
	refusal = { ...refusal, [role]: "" };
	onchange();
}
</script>

{#each roles as role, index (role)}
	{@const file = local ? files[role] : null}
	{@const staged = copies.at(index + 1)}
	{@const copy = file && staged?.file === file ? staged : null}
	<fieldset class={[requestFieldset, css({ display: "grid", gap: "0.5rem" })]}>
		<legend class={requestLegend}>{labels[role]}</legend>
		{#if !file}
			<label class={requestField}
				><span class={requestLabel}>{labels[role]}</span>
				<input
					type="text"
					inputmode="url"
					autocomplete="off"
					spellcheck="false"
					class={requestControl}
					required
					bind:value={values[role]}
					aria-describedby={`${role}-help`}
					aria-invalid={!!errors[role] && !!values[role]}
				></label
			>
			<p class={style.note} id={`${role}-help`}>
				{(values[role] && errors[role]) || hints[role]}
			</p>
		{/if}
		{#if local}
			<div class={fileRow}>
				{#if file}
					<span class={fileName}>{file.name}</span>
					<button
						class={referenceAction}
						type="button"
						onclick={() => remove(role)}
						aria-label={`Remove the ${labels[role].toLowerCase()} file`}
					>
						Remove file
					</button>
				{:else}
					<label class={requestField}
						><span class={requestLabel}>{labels[role]} file</span>
						<input
							type="file"
							class={css({ minWidth: 0, maxWidth: "100%" })}
							accept={referenceFileAccept(null)}
							aria-describedby={`${id}-${role}-limit`}
							onchange={(event) => choose(role, event)}
						></label
					>
					{#if role === "end" && files.start}
						<button
							class={referenceAction}
							type="button"
							onclick={() => {
								files = { ...files, end: files.start };
								values = { ...values, end: "" };
								refusal = { ...refusal, end: "" };
								onchange();
							}}
						>
							Use the starting frame's file
						</button>
					{/if}
				{/if}
			</div>
			<p
				class={[style.note, (refusal[role] || copy?.failed) && css({ color: "danger" })]}
				role="status"
				id={`${id}-${role}-status`}
			>
				{refusal[role] || (copy ? copies.statusAt(index + 1) : "")}
			</p>
			{#if copy?.showsProgress && !refusal[role]}
				<LocalCopyProgress {copy} label={labels[role]} />
			{/if}
			{#if copy?.failed}
				<button class={referenceAction} type="button" onclick={() => copy.retry()}>
					Try again
				</button>
			{/if}
			<p class={style.note} id={`${id}-${role}-limit`}>{limitNote}</p>
		{/if}
	</fieldset>
{/each}
<p class={style.note}>{note}</p>
