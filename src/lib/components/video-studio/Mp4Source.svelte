<script lang="ts">
import { tick } from "svelte";
import * as style from "#lib/components/image-studio/image-review-styles.ts";
import LocalCopyProgress from "#lib/components/image-studio/LocalCopyProgress.svelte";
import type { LocalCopies } from "#lib/components/image-studio/local-copy.svelte.ts";
import {
	referenceAction,
	requestField,
	requestLabel,
} from "#lib/components/image-studio/request-styles.ts";
import { maxMp4AttachedBytes, maxMp4SentBytes } from "#lib/shared/media-staging/limits.ts";
import { css } from "#styled-system/css";

let {
	audioQualified,
	file,
	copies,
	onchange,
}: {
	audioQualified: boolean;
	file: File | null;
	copies: LocalCopies;
	onchange: (file: File | null) => void;
} = $props();

const staged = $derived(copies.at(1));
const copy = $derived(file && staged?.file === file ? staged : null);
let refusal = $state("");
let picker = $state<HTMLInputElement>();
let remove = $state<HTMLButtonElement>();

async function choose(input: HTMLInputElement) {
	const clip = input.files?.[0];
	input.value = "";
	if (!clip) return;
	if (clip.size > maxMp4AttachedBytes) {
		refusal = "The attached MP4 exceeds 60 MB. Choose a smaller file.";
		return;
	}
	refusal = "";
	onchange(clip);
	await tick();
	remove?.focus();
}

async function clear() {
	onchange(null);
	await tick();
	picker?.focus();
}
</script>

<div class={requestField}>
	{#if file}
		<div class={style.actions}>
			<span class={requestLabel}>Source clip · local MP4</span>
			<button
				bind:this={remove}
				type="button"
				class={referenceAction}
				aria-label="Remove the source clip file"
				onclick={clear}
			>
				Remove file
			</button>
			{#if copy?.failed}
				<button class={referenceAction} type="button" onclick={() => copy.retry()}>
					Try again
				</button>
			{/if}
		</div>
		{#if copy?.mp4 && copy.stage}
			<p class={style.note}>
				{copy.mp4.duration.toFixed(3)} seconds · {copy.mp4.width} × {copy.mp4.height} px · H.264 ·
				{copy.mp4.audio ? "AAC-LC audio" : "Video only"} ·
				{copy.stage.size.toLocaleString("en-US")} bytes
			</p>
			{#if copy.mp4.audio}
				<p class={style.note}>Turning off Generate audio leaves the source audio in the upload.</p>
			{/if}
		{/if}
		{#if copy?.showsProgress}
			<LocalCopyProgress {copy} label="Source clip" />
		{/if}
	{:else}
		<label class={requestField}>
			<span class={requestLabel}>Attach MP4</span>
			<input
				bind:this={picker}
				type="file"
				accept="video/mp4,.mp4"
				class={css({ maxWidth: "100%" })}
				aria-describedby="mp4-limit mp4-status"
				onchange={(event) => choose(event.currentTarget)}
			>
		</label>
		<p class={style.note} id="mp4-limit">
			Attaching a file clears the link. Choose H.264 video
			{audioQualified ? "with optional AAC-LC audio" : "without audio"}, 4–15 seconds at 24–60 fps.
			Attach up to {maxMp4AttachedBytes / 1_000_000} MB. The copy sent must fit
			{maxMp4SentBytes / 1_000_000} MB.
		</p>
	{/if}
	<p
		class={[style.note, (refusal || copy?.failed) && css({ color: "danger" })]}
		role="status"
		id={file ? "reference_video-help" : "mp4-status"}
	>
		{refusal || (copy ? copies.statusAt(1) : "")}
	</p>
</div>
