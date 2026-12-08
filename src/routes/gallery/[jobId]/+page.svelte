<script lang="ts">
import type { Attachment } from "svelte/attachments";
import {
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
import { mediaFileName } from "#lib/shared/gallery/file-name.ts";
import { memberReasonText, setBadge, setWords } from "#lib/shared/gallery/image-set.ts";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
const video = $derived(data.image.mime === "video/mp4");
const words = $derived(setWords(data.image.series));
const kind = $derived(data.image.members ? words.kind : video ? "video" : "image");
// Only the selected member loads, so the tab's read cap holds for any set size.
const saved = $derived(data.image.members?.filter((member) => member.state === "saved") ?? []);
const selected = $derived(saved.find((member) => member.position === data.position) ?? saved[0]);
// The details describe the member on screen, whose type and size may differ from the cover's.
const details = $derived(selected ?? data.image);
const href = $derived(`/gallery/${encodeURIComponent(data.image.jobId)}`);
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
// The saved file could not be read through this session, or exceeds the page's limit.
let missing = $state<string | null>(null);
</script>

<svelte:head><title>Saved {kind} · Siluet</title></svelte:head>
<!-- The tab's read cap, which browser journeys read from the built page (D5). -->
<section class={page} aria-labelledby="image-title" data-read-cap={readCap}>
	<a class={link} href="/gallery">Back to Gallery</a>
	<h1 id="image-title">
		{data.image.members ? words.title : video ? "Video" : "Image"} {data.image.jobId.slice(0, 8)}
	</h1>
	{#if data.image.members && data.image.set}
		<p class={meta}>{setBadge(data.image.set)}</p>
		<ol class={positions.list} aria-label={words.list}>
			{#each data.image.members as member (member.position)}
				<li>
					{#if member.state === "saved"}
						<a
							class={member.position === selected?.position ? positions.current : link}
							href={`?position=${member.position}`}
							aria-current={member.position === selected?.position ? "page" : undefined}
							data-sveltekit-noscroll
							data-sveltekit-replacestate
							>{words.member} {member.position}</a
						>
					{:else}
						<span class={positions.gap}
							>{words.member} {member.position} ·
							{"reason" in member && member.reason
								? memberReasonText[member.reason]
								: "Not saved."}</span
						>
					{/if}
				</li>
			{/each}
		</ol>
	{/if}
	{#if !data.image.available || (data.image.members && missing === data.image.jobId)}
		<p role="status">The saved {kind} file is unavailable.</p>
	{:else if missing === data.image.jobId}
		<p role="status">The saved {kind} could not be opened here. Download it, or reload to retry.</p>
	{:else if video}
		<!-- Each job gets its own player: its playback watch and timers end with the job. -->
		{#key data.image.jobId}
			<!-- svelte-ignore a11y_media_has_caption (Creator-generated media has no caption source.) -->
			<!-- biome-ignore lint/a11y/useMediaCaption: Creator-generated media has no caption source. -->
			<video
				controls
				playsinline
				preload="metadata"
				aria-label="Saved video playback"
				class={viewer}
				{@attach privateSource(`${href}/media`, data.image.mime, "video", {
					failed: () => (missing = data.image.jobId),
				})}
				{@attach watch(data.image.jobId)}
			></video>
		{/key}
		<p class={meta} role="status">
			{#if unplayable}
				This browser can't play this video. Download it to open it in another player.
			{/if}
		</p>
	{:else}
		{@const member = data.image.members ? selected : { ...data.image, position: undefined }}
		{#if member}
			{@const position = member.position}
			{@const jobId = data.image.jobId}
			{@const src = position ? `${href}/media/${position}` : `${href}/media`}
			{#key src}
				{#if position}
					<h2>{words.member} {position}</h2>
				{/if}
				<img
					{@attach privateSource(src, member.mime, "image", {
						failed: () => (missing = data.image.jobId),
					})}
					alt={position
						? `Saved ${words.member.toLowerCase()} ${position}`
						: `Saved image from job ${data.image.jobId.slice(0, 8)}`}
					class={viewer}
					width={member.width}
					height={member.height}
				>
				{#if position}
					<PrivateDownload
						{src}
						mime={member.mime}
						kind="image"
						size={member.size}
						name={mediaFileName(data.image.jobId, member.mime, position, data.image.series)}
						label={`Download ${words.member.toLowerCase()} ${position}`}
						onunavailable={() => (missing = jobId)}
						fresh
					/>
				{/if}
			{/key}
		{/if}
	{/if}
	<SavedImageDetails
		{...data.image}
		mime={details.mime}
		width={details.width}
		height={details.height}
	/>
	<div class={viewerActions}>
		{#if data.image.available && !data.image.members}
			{#key data.image.jobId}
				<PrivateDownload
					src={`${href}/media`}
					mime={data.image.mime}
					kind={video ? "video" : "image"}
					size={kind === "image" ? data.image.size : undefined}
					name={mediaFileName(data.image.jobId, data.image.mime)}
					label={`Download ${kind}`}
				/>
			{/key}
		{/if}
		<a class={link} href={`${href}/remove`}>Remove from Gallery</a>
	</div>
</section>
