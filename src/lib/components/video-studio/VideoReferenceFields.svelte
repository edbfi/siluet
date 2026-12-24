<script module lang="ts">
// One reference list per page, as one set of frame fields: its ids are fixed, so the page's Review
// button can name the same help.
const id = "video-references";
const inputId = (index: number) => `${id}-reference-${index}`;

const viewHelpId = (group: number, view: number) => `view-${group}-${view}-help`;

/** The count line, optional Kling group guidance and each link's help in order. */
export const referenceHelpIds = (count: number, groups?: string[][]) => [
	`${id}-count`,
	...(groups
		? ["kling-help", ...groups.flatMap((group, i) => group.map((_, j) => viewHelpId(i, j)))]
		: []),
	...Array.from({ length: count }, (_, index) => `${inputId(index)}-help`),
];
</script>

<script lang="ts">
import { tick } from "svelte";
import LocalCopyProgress from "#lib/components/studio/LocalCopyProgress.svelte";
import type { LocalCopies } from "#lib/components/studio/local-copy.svelte.ts";
import {
	referenceAction,
	requestField,
	requestFieldset,
	requestLabel,
	requestLegend,
} from "#lib/components/studio/request-styles.ts";
import * as style from "#lib/components/studio/review-styles.ts";
import { checkReferenceFile, referenceFileAccept } from "#lib/shared/image-studio/references.ts";
import type { VideoComposerRow } from "#lib/shared/media-catalog/queue-row.ts";
import { miniImageAudioMax, seedanceMediaWires } from "#lib/shared/media-catalog/toapis-mini.ts";
import { maxWavAttachedBytes } from "#lib/shared/media-staging/limits.ts";
import { soundLabel } from "#lib/shared/video-studio/ext-mixed.ts";
import { klingLinkProblem, viewLabel } from "#lib/shared/video-studio/kling-references.ts";
import { clipLabel, type ReferenceLists } from "#lib/shared/video-studio/omni-clips.ts";
import {
	hintDisplay,
	poyoReferenceLabel,
	referenceErrorKey,
} from "#lib/shared/video-studio/poyo-references.ts";
import type { referenceHints } from "#lib/shared/video-studio/reference-hints.ts";
import {
	type SeedanceReferenceKind,
	seedanceReferenceLabel,
} from "#lib/shared/video-studio/seedance-references.ts";
import { css } from "#styled-system/css";
import LinkField from "./LinkField.svelte";
import { mp4FileProblem, mp4Summary } from "./mp4.ts";

// Siluet sends the public URLs in list order without opening them. When the provider documents
// a prompt token for each position, show it beside the slot. Otherwise show the hint once.
// Adding, removing and moving references keeps keyboard focus on the list.
let {
	hints,
	imageLinkHint,
	imageGuide,
	muse,
	pixverse,
	references,
	kind,
	clips,
	values = $bindable(),
	tailCount = $bindable(),
	soundCount = $bindable(),
	groups = $bindable(),
	kling,
	files = $bindable([]),
	copies,
	mp4Hint,
	errors,
	onchange,
}: {
	hints: typeof referenceHints;
	imageLinkHint?: string;
	imageGuide?: string;
	muse: boolean;
	pixverse: boolean;
	references: NonNullable<VideoComposerRow["references"]>;
	kind: SeedanceReferenceKind | null;
	/** Gemini Omni's or Seedance 2.5 Ext's limits. Clips follow the images, as Mini's audio does. */
	clips?: ReferenceLists;
	values: string[];
	tailCount: number;
	/** Seedance 2.5 Ext's sounds, after its clips. */
	soundCount: number;
	groups: string[][];
	kling: boolean;
	files?: (File | null)[];
	copies?: LocalCopies;
	mp4Hint?: string;
	errors: Partial<Record<string, string>>;
	/** Called after a change that is not typing, so the page sets its Review aside. */
	onchange: (swappedEqualLinks?: boolean) => void;
} = $props();

let status = $state("");
let checking = $state(false);
let fileErrors = $state<string[]>([]);
let add = $state<HTMLButtonElement>();
const shown = $derived(kind === null ? hintDisplay(references, values.length) : null);
const labelFor = (index: number) =>
	kind
		? seedanceReferenceLabel(kind, index + 1, values.length, tailCount)
		: [poyoReferenceLabel, clipLabel, soundLabel][groupOf(index)](
				index - heads[groupOf(index)] + 1,
			);
const helpText = [style.note, css({ _empty: { position: "absolute" } })];
const media = $derived(kind === "video" ? "video" : "image");
const localVideo = $derived(kind === "video" && !!copies);
// Mini keeps audio after the ordered images. One local WAV occupies the entire audio group.
const mixed = $derived(kind === "image-audio" || !!clips);
const singleImage = $derived(
	!mixed && kind !== "video" && references.min === 1 && references.max === 1,
);
const soundStart = $derived(values.length - soundCount);
const tailStart = $derived(mixed ? soundStart - tailCount : values.length);
// Where the images, the tail and Ext's sounds start, then the end of the list.
const heads = $derived([0, tailStart, soundStart, values.length]);
const groupOf = (index: number) => (index < tailStart ? 0 : index < soundStart ? 1 : 2);
const imageMax = $derived(
	clips && tailCount
		? clips.images
		: kind === "image-audio"
			? seedanceMediaWires.image.documentedMax
			: references.max,
);
const wavHold = $derived(
	mixed && (tailCount > 1 ? hints.wavMultiple : values[tailStart] && hints.wavLink),
);
const urlHint = (index: number) =>
	imageLinkHint ??
	(clips && index >= tailStart
		? clips.links[groupOf(index) - 1]
		: references.httpsOnly
			? hints.image
			: kind === "image-audio"
				? hints.pair[index >= tailStart ? 1 : 0]
				: hints[kind ?? "poyo"]);
const tokens = $derived(shown && "slots" in shown ? shown.slots : null);
const total = $derived(values.length + groups.flat().length);
const byId = (id: string) => document.getElementById(id);
// With no index, append a slot and focus it, even when its Add button disappears.
async function change(list: unknown[], index = list.length, move = false) {
	if (index === list.length) list.push(list === groups ? ["", ""] : "");
	else {
		const [item] = list.splice(index, 1);
		if (move) list.splice(index - 1, 0, item);
	}
	onchange();
	await tick();
	if (list === groups[0] && !list.length) return byId("add-start")?.focus();
	const at = Math.min(index - Number(move), list.length - 1);
	const subject = list === groups ? at : groups.indexOf(list as string[]);
	const view = list === groups ? 0 : at;
	(byId(`view-${subject}-${view}`) ?? byId("add-subject"))?.focus();
}
const actions = css({ display: "flex", flexWrap: "wrap", gap: "0 0.75rem" });

async function focusInput(index: number, group = 0) {
	await tick();
	(
		byId(inputId(index)) ??
		byId(`${inputId(index)}-file`) ??
		byId(`${id}-add-${group}`) ??
		add
	)?.focus();
}
async function append(group = 0) {
	const index = heads[group + 1];
	values.splice(index, 0, "");
	if (group > 1) soundCount++;
	else if (group) tailCount++;
	if (copies) {
		files.splice(index, 0, null);
		fileErrors.splice(index, 0, "");
	}
	status = "";
	onchange();
	await focusInput(index);
}
async function remove(index: number) {
	const label = labelFor(index);
	const group = groupOf(index);
	values.splice(index, 1);
	if (group > 1) soundCount--;
	else if (group) tailCount--;
	// Without its last clip, Gemini Omni's list needs an image again.
	if (!values.length && references.min) values.push("");
	if (copies) {
		files.splice(index, 1);
		fileErrors.splice(index, 1);
	}
	status = `${label} removed.`;
	onchange();
	// Focus stays on the list: the reference that took its place, the one before it, or Add.
	// An emptied list of Seedance 2.5 Ext hands focus to its own Add button.
	const emptied = clips?.mixed && heads[group] === heads[group + 1];
	await focusInput(emptied ? -1 : Math.min(index, heads[group + 1] - 1), group);
}
async function move(index: number, by: -1 | 1) {
	const target = index + by;
	const reorder = <T>(items: readonly T[]) => {
		const next = [...items];
		[next[index], next[target]] = [next[target], next[index]];
		return next;
	};
	values = reorder(values);
	if (copies) {
		files = reorder(files);
		fileErrors = reorder(fileErrors);
	}
	const group = groupOf(index);
	status = `${labelFor(index)} moved to position ${target + 1 - heads[group]} of ${heads[group + 1] - heads[group]}.`;
	onchange(!files[index] && !files[target] && values[index] === values[target]);
	await tick();
	const preferred = byId(
		`${inputId(target)}-${by === -1 ? "up" : "down"}`,
	) as HTMLButtonElement | null;
	const alternate = byId(
		`${inputId(target)}-${by === -1 ? "down" : "up"}`,
	) as HTMLButtonElement | null;
	(preferred && !preferred.disabled ? preferred : (alternate ?? null))?.focus();
}

async function chooseFile(index: number, event: Event & { currentTarget: HTMLInputElement }) {
	const control = event.currentTarget;
	const file = control.files?.[0];
	control.value = "";
	if (!file || wavHold) return;
	checking = true;
	try {
		const problem = localVideo
			? mp4FileProblem(file)
			: mixed
				? file.size > maxWavAttachedBytes
					? "The attached WAV exceeds 32 MB."
					: null
				: await checkReferenceFile(null, file);
		if (!control.isConnected) return;
		// The slot's label is added when shown, so a moved slot names its current position.
		fileErrors[index] = problem ?? "";
		if (problem) return;
		files[index] = file;
		values[index] = "";
		onchange();
		if (localVideo || mixed) await focusInput(index);
	} finally {
		checking = false;
	}
}
</script>

{#snippet addReference()}
	{#if (clips || total < references.max) && tailStart < imageMax}
		<button
			class={referenceAction}
			type="button"
			bind:this={add}
			disabled={checking}
			onclick={() => append()}
		>
			Add a reference {media}
		</button>
	{/if}
{/snippet}
{#snippet addTail()}
	{#if mixed &&
		(clips
			? tailCount < clips.max
			: total < references.max &&
				tailCount < seedanceMediaWires.audio.documentedMax &&
				!files[tailStart])}
		<button
			id={clips?.mixed && `${id}-add-1`}
			class={referenceAction}
			type="button"
			disabled={checking}
			onclick={() => append(1)}
		>
			{clips ? "Add a reference video" : "Add an audio reference"}
		</button>
	{/if}
{/snippet}

<fieldset
	class={[requestFieldset, css({ display: "grid", gap: "0.75rem" })]}
	aria-describedby={kind === "video" || copies || clips?.mixed ? `${id}-count` : undefined}
>
	<legend class={requestLegend}>
		{kind === "video"
			? values.length > 1
				? "Video references"
				: "Reference video"
			: mixed
				? (clips?.legend ?? "Reference images and audio")
				: singleImage
					? "Reference image"
					: "Reference images"}
	</legend>
	<p class={style.note} id={`${id}-count`} role={localVideo ? "status" : undefined}>
		{localVideo
			? mp4Hint
			: kind === "image-audio"
				? hints.pairCount +
					(references.max < miniImageAudioMax ? ` Use up to ${references.max} links in total.` : "")
				: (clips?.mixed?.count ??
					(references.min === imageMax && !copies
						? `Add ${imageMax} public ${media} link${imageMax === 1 ? "" : "s"}.`
						: `Add ${clips && tailCount ? 0 : references.min} to ${imageMax} public ${media} links${copies ? " or local files" : ""}, in the order to send them. ${copies ? hints.h3ReferenceFileLimits : ""}`))}
		{imageGuide ?? ""}
		{pixverse ? hints.pixverse : ""}
		{muse ? `Use @Image1 to @Image10 in slot order. ${hints.muse}` : ""}
		{errors.references ?? ""}
	</p>
	{#each values as _, index (index)}
		{@const label = labelFor(index)}
		{@const group = groupOf(index)}
		{@const first = heads[group]}
		{@const count = heads[group + 1] - first}
		{@const local = copies && (!mixed || index === values.length - 1)}
		{@const error = errors[referenceErrorKey(index + 1)]}
		{@const file = local ? files[index] : null}
		{@const staged = copies?.at(index + 1)}
		{@const copy = file && staged?.file === file ? staged : null}
		{#if mixed && index === tailStart}
			{@render addReference()}
		{/if}
		{#if soundCount && index === soundStart}
			{@render addTail()}
		{/if}
		<div class={css({ display: "grid", gap: "0.25rem" })}>
			{#if file}
				<p class={requestLabel}>
					{label}{tokens ? ` · prompt name ${tokens[index]}` : ""}
				</p>
			{:else if !localVideo}
				<LinkField
					id={inputId(index)}
					label={`${label}${tokens ? ` · prompt name ${tokens[index]}` : ""}`}
					bind:value={values[index]}
					oninput={() => (fileErrors[index] = "")}
					helpId={`${inputId(index)}-help`}
					describedBy={`${inputId(index)}-help ${id}-count`}
					invalid={!!error && (kind === "video" || !!values[index])}
				/>
			{/if}
			<p class={style.note} id={`${inputId(index)}-help`} role={file ? "status" : undefined}>
				{file
					? copy
						? (copies?.statusAt(index + 1) ?? "")
						: ""
					: localVideo
						? ""
						: kind === "video"
							? urlHint(index)
							: (values[index] && error) || urlHint(index)}
				{#if kind === "video" && !localVideo && error}
					<br><span>{error}</span>
				{/if}
			</p>
			{#if copy?.showsProgress && !fileErrors[index]}
				<LocalCopyProgress {copy} {label} />
			{/if}
			{#if local}
				{#if file}
					<div class={actions}>
						<span class={css({ overflowWrap: "anywhere" })}>
							{file.name}
							{#if localVideo && copy?.mp4 && copy.stage}
								· {mp4Summary(copy.mp4, copy.stage.size)}
							{/if}
						</span>
						<button
							type="button"
							id={`${inputId(index)}-file`}
							class={referenceAction}
							onclick={() => {
								files[index] = null;
								onchange();
								void focusInput(index);
							}}
							aria-label={`Remove the file for ${label.toLowerCase()}`}
						>
							Remove file
						</button>
						{#if copy?.failed}
							<button type="button" class={referenceAction} onclick={() => copy.retry()}>
								Try again
							</button>
						{/if}
					</div>
				{:else}
					<label class={requestField}>
						<span class={requestLabel}
							>{localVideo ? label : mixed ? "Attach WAV" : `${label} file`}</span
						>
						<input
							type="file"
							id={`${inputId(index)}-file`}
							accept={localVideo
								? "video/mp4,.mp4"
								: mixed
									? "audio/wav,.wav"
									: referenceFileAccept(null)}
							class={css({ maxWidth: "100%" })}
							aria-describedby={`${id}-count ${inputId(index)}-status`}
							disabled={checking || !!wavHold}
							onchange={(event) => chooseFile(index, event)}
						>
					</label>
				{/if}
				<p class={style.note} id={`${inputId(index)}-status`} role="status">
					{wavHold ||
						(fileErrors[index]
							? `${label}. ${fileErrors[index]}`
							: mixed && !file
								? hints.wav
								: "")}
				</p>
			{/if}
			{#if clips || (kind !== "video" && !mixed && !singleImage) || count > 1}
				<div class={actions}>
					{#each [-1, 1] as const as by (by)}
						{@const way = by < 0 ? "up" : "down"}
						<button
							class={referenceAction}
							type="button"
							id={`${inputId(index)}-${way}`}
							disabled={checking || index === (by < 0 ? first : first + count - 1)}
							onclick={() => move(index, by)}
							aria-label={`Move ${way} ${label.toLowerCase()}`}
						>
							Move {way}
						</button>
					{/each}
					<button
						class={referenceAction}
						type="button"
						disabled={checking || (values.length <= references.min && !(clips && group))}
						onclick={() => remove(index)}
						aria-label={`Remove ${label.toLowerCase()}`}
					>
						Remove
					</button>
				</div>
			{/if}
		</div>
	{/each}
	{#if tailStart === values.length}
		{@render addReference()}
	{/if}
	{#if !soundCount}
		{@render addTail()}
	{/if}
	{#if clips?.mixed && soundCount < clips.mixed.sounds}
		<button id={`${id}-add-2`} class={referenceAction} type="button" onclick={() => append(2)}>
			Add an audio reference
		</button>
	{/if}
	{#if kling}
		<p class={style.note} role="status" id="kling-help">
			{total}/10 links · {values.length + groups[0].length + groups.length - 1}/15 assets.
			{hints.kling}
		</p>
		{#snippet controls(list: unknown[], i: number, name: string, min: number)}
			<div class={actions}>
				{#if min}
					<button
						class={referenceAction}
						type="button"
						disabled={i <= Number(list === groups)}
						onclick={() => change(list, i, true)}
					>
						Move up {name}
					</button>
				{/if}
				<button
					class={referenceAction}
					type="button"
					disabled={list.length <= min}
					onclick={() => change(list, i)}
				>
					Remove {name}
				</button>
			</div>
		{/snippet}
		{#each groups as group, i (i)}
			{#if i}
				{@render controls(groups, i, `@Element${i}`, 1)}
			{/if}
			{#each group as _, j (j)}
				{@const name = i ? viewLabel(i - 1, j) : "Starting frame"}
				{@const problem = group[j] && klingLinkProblem(group[j], hints.klingError)}
				<LinkField
					id={`view-${i}-${j}`}
					label={name}
					bind:value={group[j]}
					helpId={viewHelpId(i, j)}
					invalid={!!problem}
				/>
				<p class={helpText} id={viewHelpId(i, j)}>
					{group[j] ? problem : hints.klingEmpty}
				</p>
				{@render controls(group, j, name, i ? 2 : 0)}
			{/each}
			{#if group.length < (i ? 4 : 1)}
				<button
					id={i ? undefined : "add-start"}
					type="button"
					class={referenceAction}
					disabled={total >= 10}
					onclick={() => change(group)}
				>
					{i ? `Add view to @Element${i}` : "Add starting frame"}
				</button>
			{/if}
		{/each}
		<button
			id="add-subject"
			type="button"
			class={referenceAction}
			disabled={total > 8}
			onclick={() => change(groups)}
		>
			Add subject
		</button>
	{:else if kind === "video"}
		<p class={style.note}>{values.length > 1 ? hints.videosPrompt : hints.videoPrompt}</p>
	{:else if kind === "image-audio"}
		<p class={style.note}>{hints.pairPrompt}</p>
	{:else if kind === "image"}
		<p class={style.note}>{hints.imagePrompt}</p>
	{:else if shown && "once" in shown}
		<p class={style.note}>{shown.once}</p>
	{/if}
	<p class={helpText} role="status">{status}</p>
</fieldset>
