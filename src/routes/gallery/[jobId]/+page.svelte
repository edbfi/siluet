<script lang="ts">
import type { Attachment } from "svelte/attachments";
import {
	layerBase,
	layerCanvas,
	layerOverlay,
	layerText,
	link,
	meta,
	page,
	positions,
	viewer,
	viewerActions,
} from "#lib/components/gallery/gallery-styles.ts";
import PrivateDownload from "#lib/components/gallery/PrivateDownload.svelte";
import { playability } from "#lib/components/gallery/playability.ts";
import SavedImageDetails from "#lib/components/gallery/SavedImageDetails.svelte";
import { privateSource, readCap } from "#lib/components/media/private-media.ts";
import { layerFileName, mediaFileName } from "#lib/shared/gallery/file-name.ts";
import { memberReasonText, setBadge, setWords } from "#lib/shared/gallery/image-set.ts";
import { layerCountText } from "#lib/shared/gallery/positioned-layers.ts";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
const video = $derived(data.image.mime === "video/mp4");
const positioned = $derived(data.image.layerCount !== undefined);
const words = $derived(setWords(data.image.series));
const kind = $derived(
	positioned ? "image decomposition" : data.image.members ? words.kind : video ? "video" : "image",
);
const ordinary = $derived(
	data.image.members?.map((member) => ({
		...member,
		label: `${words.member} ${member.position}`,
	})),
);
const layers = $derived(
	data.image.layers?.map((member) => ({
		...member,
		state: "saved" as const,
		label: member.name ?? (member.position === 1 ? "Base image" : `Layer ${member.position - 1}`),
	})),
);
const members = $derived(layers ?? ordinary);
const saved = $derived(members?.filter((member) => member.state === "saved") ?? []);
const selected = $derived(saved.find((member) => member.position === data.position) ?? saved[0]);
const details = $derived(selected ?? data.image);
const base = $derived(layers?.[0]);
const layer = $derived(layers?.find((member) => member.position === selected?.position));
const href = $derived(`/gallery/${encodeURIComponent(data.image.jobId)}`);
const source = $derived(`${href}/media${selected ? `/${selected.position}` : ""}`);
// The job whose clip this browser cannot play; another item starts without the note.
let failed = $state<string | null>(null);
const unplayable = $derived(failed === data.image.jobId);
/** Watch one job's player; its reports concern that job only, and its note goes with it. */
const watch =
	(job: string): Attachment<HTMLVideoElement> =>
	(video) => {
		const detach = playability((cannot) => {
			if (cannot) failed = job;
			else if (failed === job) failed = null;
		})(video);
		return () => {
			detach?.();
			if (failed === job) failed = null;
		};
	};
let missing = $state<string | null>(null);
const unavailable = () => (missing = data.image.jobId);
</script>

<svelte:head><title>Saved {kind} · Siluet</title></svelte:head>
<!-- The tab's read cap, which browser journeys read from the built page (D5). -->
<section class={page} aria-labelledby="image-title" data-read-cap={readCap}>
	<a class={link} href="/gallery">Back to Gallery</a>
	<h1 id="image-title">
		{positioned
			? "Image decomposition"
			: data.image.members
				? words.title
				: video
					? "Video"
					: "Image"} {data.image.jobId.slice(0, 8)}
	</h1>
	{#if data.image.layerCount !== undefined}
		<p class={meta}>{layerCountText(data.image.layerCount)}</p>
	{:else if data.image.set}
		<p class={meta}>{setBadge(data.image.set)}</p>
	{/if}
	{#if members}
		<ol class={positions.list} aria-label={positioned ? "Layers in stack order" : words.list}>
			{#each members as member (member.position)}
				<li>
					{#if member.state === "saved"}
						<a
							class={member.position === selected?.position ? positions.current : link}
							href={`?position=${member.position}`}
							aria-current={member.position === selected?.position ? "page" : undefined}
							data-sveltekit-noscroll
							data-sveltekit-replacestate
							>{member.label}</a
						>
					{:else}
						<span class={positions.gap}>{member.label} · {memberReasonText[member.reason]}</span>
					{/if}
				</li>
			{/each}
		</ol>
	{/if}
	{#if !data.image.available || (members && missing === data.image.jobId)}
		<p role="status">The saved {kind} file is unavailable.</p>
	{:else if missing === data.image.jobId}
		<p role="status">The saved {kind} could not be opened here. Download it, or reload to retry.</p>
	{:else if video}
		{#key data.image.jobId}
			<!-- svelte-ignore a11y_media_has_caption (Creator-generated media has no caption source.) -->
			<!-- biome-ignore lint/a11y/useMediaCaption: Creator-generated media has no caption source. -->
			<video
				controls
				playsinline
				preload="metadata"
				aria-label="Saved video playback"
				class={viewer}
				{@attach privateSource(`${href}/media`, data.image.mime, "video", { failed: unavailable })}
				{@attach watch(data.image.jobId)}
			></video>
		{/key}
		<p class={meta} role="status">
			{#if unplayable}
				This browser can't play this video. Download it to open it in another player.
			{/if}
		</p>
	{:else if base}
		<div
			class={layerCanvas}
			style:max-width={`min(100%, ${base.width}px, ${(70 * base.width) / base.height}vh)`}
		>
			<img
				alt="Decomposition base"
				class={layerBase}
				width={base.width}
				height={base.height}
				{@attach privateSource(`${href}/media/1`, base.mime, "image", { failed: unavailable })}
			>
			{#if layer?.box}
				{@const [left, top, right, bottom] = layer.box}
				{#key source}
					<img
						alt={layer.label}
						class={layerOverlay}
						style:--layer-left={`${(left / base.width) * 100}%`}
						style:--layer-top={`${(top / base.height) * 100}%`}
						style:--layer-width={`${((right - left) / base.width) * 100}%`}
						style:--layer-height={`${((bottom - top) / base.height) * 100}%`}
						{@attach privateSource(source, layer.mime, "image", { failed: unavailable })}
					>
				{/key}
			{/if}
		</div>
		{#if layer?.description}
			<p class={layerText}>{layer.description}</p>
		{/if}
		{#if layer?.ocr && (layer.ocr.text || layer.ocr.lines.some(({ runs }) => runs.length))}
			<details>
				<summary>Recognized text</summary>
				<p class={layerText}>
					{layer.ocr.text ??
						layer.ocr.lines.map(({ runs }) => runs.map(({ text }) => text).join("")).join("\n")}
				</p>
			</details>
		{/if}
		{#if layer?.omitted}
			<p class={meta}>Some layer details could not be saved.</p>
		{/if}
	{:else}
		{#key source}
			{#if selected}
				<h2>{selected.label}</h2>
			{/if}
			<img
				{@attach privateSource(source, details.mime, "image", { failed: unavailable })}
				alt={selected
					? `Saved ${selected.label.toLowerCase()}`
					: `Saved image from job ${data.image.jobId.slice(0, 8)}`}
				class={viewer}
				width={details.width}
				height={details.height}
			>
			{#if selected}
				<PrivateDownload
					src={source}
					mime={details.mime}
					kind="image"
					size={details.size}
					name={mediaFileName(data.image.jobId, details.mime, selected.position, data.image.series)}
					label={`Download ${selected.label.toLowerCase()}`}
					onunavailable={unavailable}
					fresh
				/>
			{/if}
		{/key}
	{/if}
	<SavedImageDetails
		{...data.image}
		mime={details.mime}
		width={details.width}
		height={details.height}
	/>
	<div class={viewerActions}>
		{#if data.image.available &&
			(!data.image.members || layer) &&
			(!positioned || missing !== data.image.jobId)}
			{#key source}
				<PrivateDownload
					src={source}
					mime={details.mime}
					kind={video ? "video" : "image"}
					size={video ? undefined : details.size}
					name={layer
						? layerFileName(data.image.jobId, layer.mime, layer.position)
						: mediaFileName(data.image.jobId, details.mime)}
					label={layer
						? layer.position === 1
							? "Download base image"
							: `Download layer ${layer.position - 1}`
						: `Download ${kind}`}
					onunavailable={layer ? unavailable : undefined}
					fresh={!!layer}
				/>
			{/key}
		{/if}
		<a class={link} href={`${href}/remove`}>Remove from Gallery</a>
	</div>
</section>
