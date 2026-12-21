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
	positions,
	viewerActions,
} from "#lib/components/gallery/gallery-styles.ts";
import PrivateDownload from "#lib/components/gallery/PrivateDownload.svelte";
import SavedImage from "#lib/components/gallery/SavedImage.svelte";
import SavedImageDetails from "#lib/components/gallery/SavedImageDetails.svelte";
import SavedVideo from "#lib/components/gallery/SavedVideo.svelte";
import PrivateExport from "#lib/components/media/PrivateExport.svelte";
import { privateSource } from "#lib/components/media/private-media.ts";
import { layerFileName, mediaFileName } from "#lib/shared/gallery/file-name.ts";
import { memberReasonText, setBadge, setWords } from "#lib/shared/gallery/image-set.ts";
import { galleryImageLimits } from "#lib/shared/gallery/limits.ts";
import { layerCountText } from "#lib/shared/gallery/positioned-layers.ts";
import { shortJobId } from "#lib/shared/jobs/short-id.ts";
import type { PageProps } from "./$types";

let {
	data,
	image,
	pair,
	kind,
}: {
	pair?: 1 | 2;
	kind: string;
	data: PageProps["data"];
	image: NonNullable<PageProps["data"]["image"]>;
} = $props();
const video = $derived(image.mime === "video/mp4");
const summary = $derived(
	image.layerCount !== undefined
		? layerCountText(image.layerCount)
		: image.set && setBadge(image.set),
);
const words = $derived(setWords(image.series));

const layers = $derived(
	image.layers?.map((member) => ({
		...member,
		state: "saved" as const,
		label: member.name ?? (member.position === 1 ? "Base image" : `Layer ${member.position - 1}`),
	})),
);
const members = $derived(
	layers ??
		image.members?.map((member) => ({
			...member,
			label: `${words.member} ${member.position}`,
		})),
);
const saved = $derived(members?.filter((member) => member.state === "saved") ?? []);
const selected = $derived(saved.find((member) => member.position === data.position) ?? saved[0]);
const details = $derived(selected ?? image);
const position = $derived(pair ?? selected?.position);
const label = $derived((selected?.label ?? kind).toLowerCase());
const base = $derived(layers?.[0]);
const layer = $derived(layers?.find((member) => member.position === position));
const box = $derived(layer?.box);
const ocr = $derived(layer?.ocr);
const downloadLabel = $derived(
	layer
		? layer.position === 1
			? "base image"
			: `layer ${layer.position - 1}`
		: image.codec === "hevc-main10"
			? "original"
			: label,
);
const href = $derived(`/gallery/${encodeURIComponent(image.jobId)}`);
const source = $derived(
	`${href}/media${position ? `/${position}` : ""}${pair ? `/${image.revision}` : ""}`,
);
let missing = $state<string | null>(null);
let failed = $state<string | null>(null);
const ref = $derived(pair ? `?position=${pair}&revision=${image.revision}` : "");
const unavailableFile = $derived(missing === image.jobId);
const media = $derived({
	src: source,
	mime: details.mime,
	name: layer
		? layerFileName(image.jobId, layer.mime, layer.position)
		: mediaFileName(image.jobId, details.mime, position, image.series),
	kind: video ? ("video" as const) : ("image" as const),
	onunavailable: position ? unavailable : undefined,
});
const problem = $derived.by(() => {
	if (pair && (unavailableFile || failed))
		return `${kind} could not be opened. Reload to check the file.`;
	if (!image.available || (members && unavailableFile))
		return `The saved ${kind} file is unavailable.`;
	if (unavailableFile || failed === source)
		return `The saved ${kind} could not be opened here. Download it, or reload to retry.`;
	return null;
});
function unavailable(permanent = true) {
	if (permanent) missing = image.jobId;
	else failed = source;
}
</script>

{#if pair}
	<SavedImageDetails {...image} />
{/if}
{#if summary}
	<p class={meta}>{summary}</p>
{/if}
{#if members}
	<ol class={positions.list} aria-label={layers ? "Layers in stack order" : words.list}>
		{#each members as member (member.position)}
			<li>
				{#if member.state === "saved"}
					<a
						class={member.position === position ? positions.current : link}
						href={`?position=${member.position}`}
						aria-current={member.position === position ? "page" : undefined}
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
	{#if !pair || !unavailableFile}
		{#key image.jobId}
			{@const available = image.available && (!members || (!!selected && !unavailableFile))}
			<div class={download.group}>
				{#if available}
					{#key source}
						<PrivateDownload
							{...media}
							size={video ? undefined : details.size}
							label={`Download ${downloadLabel}`}
							fresh={!!position}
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
				{#if available && !pair}
					<p class={download.status}>
						Exports go to the Siluet machine. Remove leaves exported copies alone.
					</p>
				{/if}
			</div>
		{/key}
		<a class={link} href={`${href}/remove${ref}`}
			>{pair ? "Remove both from Gallery" : "Remove from Gallery"}</a
		>
	{/if}
</div>
{#if problem}
	<p role="status">{problem}</p>
{:else if video && image.revision}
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
		{#if layer && box}
			{#key source}
				<img
					alt={layer.label}
					class={layerOverlay}
					style:--layer-left={`${(box[0] / base.width) * 100}%`}
					style:--layer-top={`${(box[1] / base.height) * 100}%`}
					style:--layer-width={`${((box[2] - box[0]) / base.width) * 100}%`}
					style:--layer-height={`${((box[3] - box[1]) / base.height) * 100}%`}
					{@attach privateSource(source, layer.mime, "image", { failed: unavailable })}
				>
			{/key}
		{/if}
	</div>
	{#if layer?.description}
		<p class={layerText}>{layer.description}</p>
	{/if}
	{#if ocr && (ocr.text || ocr.lines.some(({ runs }) => runs.length))}
		<details>
			<summary>Recognized text</summary>
			<p class={layerText}>
				{ocr.text ?? ocr.lines.map(({ runs }) => runs.map(({ text }) => text).join("")).join("\n")}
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
			preview={position ? undefined : `${href}/thumbnail`}
			{...details}
			large={details.width * details.height > galleryImageLimits.pixels ||
				details.size > galleryImageLimits.bytes}
			alt={position ? `Saved ${label}` : `Saved image from job ${shortJobId(image.jobId)}`}
			{unavailable}
		/>
	{/key}
{/if}
{#if !pair}
	<SavedImageDetails {...image} {...details} />
{/if}
