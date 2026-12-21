<script lang="ts">
import {
	actions,
	download,
	layerBase,
	layerCanvas,
	layerOverlay,
	layerText,
	link,
	meta,
	page,
	positions,
	viewerActions,
} from "#lib/components/gallery/gallery-styles.ts";
import PrivateDownload from "#lib/components/gallery/PrivateDownload.svelte";
import SavedImage from "#lib/components/gallery/SavedImage.svelte";
import SavedImageDetails from "#lib/components/gallery/SavedImageDetails.svelte";
import SavedVideo from "#lib/components/gallery/SavedVideo.svelte";
import PrivateExport from "#lib/components/media/PrivateExport.svelte";
import { privateSource, readCap } from "#lib/components/media/private-media.ts";
import { layerFileName, mediaFileName } from "#lib/shared/gallery/file-name.ts";
import { memberReasonText, setBadge, setWords } from "#lib/shared/gallery/image-set.ts";
import { galleryImageLimits } from "#lib/shared/gallery/limits.ts";
import { layerCountText } from "#lib/shared/gallery/positioned-layers.ts";
import { shortJobId } from "#lib/shared/jobs/short-id.ts";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
const image = $derived(data.image);
const video = $derived(image.mime === "video/mp4");
const positioned = $derived(image.layerCount !== undefined);
const words = $derived(setWords(image.series));
const kind = $derived(
	positioned ? "image decomposition" : image.members ? words.kind : video ? "video" : "image",
);
const ordinary = $derived(
	image.members?.map((member) => ({
		...member,
		label: `${words.member} ${member.position}`,
	})),
);
const layers = $derived(
	image.layers?.map((member) => ({
		...member,
		state: "saved" as const,
		label: member.name ?? (member.position === 1 ? "Base image" : `Layer ${member.position - 1}`),
	})),
);
const members = $derived(layers ?? ordinary);
const saved = $derived(members?.filter((member) => member.state === "saved") ?? []);
const selected = $derived(saved.find((member) => member.position === data.position) ?? saved[0]);
const details = $derived(selected ?? image);
const base = $derived(layers?.[0]);
const layer = $derived(layers?.find((member) => member.position === selected?.position));
const href = $derived(`/gallery/${encodeURIComponent(image.jobId)}`);
const source = $derived(`${href}/media${selected ? `/${selected.position}` : ""}`);
let missing = $state<string | null>(null);
let failed = $state<string | null>(null);
function unavailable(permanent = true) {
	if (permanent) missing = image.jobId;
	else failed = source;
}
</script>

<svelte:head><title>Saved {kind} · Siluet</title></svelte:head>
<!-- The tab's read cap, which browser journeys read from the built page (D5). -->
<section class={page} aria-labelledby="image-title" data-read-cap={readCap}>
	<a class={link} href="/gallery">Back to Gallery</a>
	<h1 id="image-title">
		{positioned ? "Image decomposition" : image.members ? words.title : video ? "Video" : "Image"}
		{shortJobId(image.jobId)}
	</h1>
	{#if image.layerCount !== undefined}
		<p class={meta}>{layerCountText(image.layerCount)}</p>
	{:else if image.set}
		<p class={meta}>{setBadge(image.set)}</p>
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
						<span class={positions.gap}
							>{member.label} ·
							{data.captured?.[member.position] ?? memberReasonText[member.reason]}</span
						>
					{/if}
				</li>
			{/each}
		</ol>
		{#if data.captured}
			<a class={link} href={`/jobs/${encodeURIComponent(image.jobId)}`}>Manage originals in Jobs</a>
		{/if}
	{/if}
	<!-- Keep actions in place as private media loads or fails. -->
	<div class={viewerActions}>
		{#key image.jobId}
			{@const available = image.available && (!members || (!!selected && missing !== image.jobId))}
			{@const name = layer
				? layerFileName(image.jobId, layer.mime, layer.position)
				: mediaFileName(image.jobId, details.mime, selected?.position, image.series)}
			{@const media = {
				src: source,
				mime: details.mime,
				name,
				kind: video ? ("video" as const) : ("image" as const),
				onunavailable: selected ? unavailable : undefined,
			}}
			<div class={download.group}>
				{#if available}
					{#key source}
						<PrivateDownload
							{...media}
							size={video ? undefined : details.size}
							label={layer
								? layer.position === 1
									? "Download base image"
									: `Download layer ${layer.position - 1}`
								: selected
									? `Download ${selected.label.toLowerCase()}`
									: image.codec === "hevc-main10"
										? "Download original"
										: `Download ${kind}`}
							fresh={!!selected}
						/>
					{/key}
				{/if}
				<PrivateExport
					{available}
					{...media}
					downloadUrl={`${source}?download=1`}
					size={details.size}
					{actions}
					status={download.status}
				/>
				{#if available}
					<p class={download.status}>
						Exports go to the Siluet machine. Remove leaves exported copies alone.
					</p>
				{/if}
			</div>
		{/key}
		<a class={link} href={`${href}/remove`}>Remove from Gallery</a>
	</div>
	{#if !image.available || (members && missing === image.jobId)}
		<p role="status">The saved {kind} file is unavailable.</p>
	{:else if missing === image.jobId || failed === source}
		<p role="status">The saved {kind} could not be opened here. Download it, or reload to retry.</p>
	{:else if image.revision}
		{#key image.revision}
			<SavedVideo src={source} clip={image} {unavailable} />
		{/key}
	{:else if base}
		<div
			class={layerCanvas}
			style:max-width={`min(100%, ${base.width}px, ${(75 * base.width) / base.height}dvh)`}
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
			<SavedImage
				src={source}
				preview={selected ? undefined : `${href}/thumbnail`}
				mime={details.mime}
				width={details.width}
				height={details.height}
				large={details.width * details.height > galleryImageLimits.pixels ||
					details.size > galleryImageLimits.bytes}
				alt={selected
					? `Saved ${selected.label.toLowerCase()}`
					: `Saved image from job ${shortJobId(image.jobId)}`}
				{unavailable}
			/>
		{/key}
	{/if}
	<SavedImageDetails {...image} mime={details.mime} width={details.width} height={details.height} />
</section>
