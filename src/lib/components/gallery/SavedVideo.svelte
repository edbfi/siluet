<script lang="ts">
import { untrack } from "svelte";
import type { Attachment } from "svelte/attachments";
import { capturePoster } from "./capture-poster";
import { meta, viewer } from "./gallery-styles";
import { type PlaybackIssue, playability } from "./playability";
import { videoSource } from "./video-source";

let {
	src,
	clip,
	unavailable,
}: {
	src: string;
	clip: {
		revision?: string;
		size: number;
		width: number;
		height: number;
		poster?: boolean;
		codec?: string;
	};
	unavailable: () => void;
} = $props();

// Updating a sibling can replace the clip object while playback stays on the same revision.
const revision = $derived(clip.revision);
const size = $derived(clip.size);
const hevc = $derived(clip.codec === "hevc-main10");
let settledPoster: string | undefined;
let opened = $state(false);
// Reserve the verified frame only until the player reports its own display dimensions.
let readyState = $state(0);
let issue = $state<PlaybackIssue>(null);
const attach: Attachment<HTMLVideoElement> = (video) => {
	if (!revision) return;
	// Probe Main 10 before reserving a private read. A positive or inconclusive
	// answer still needs an actual picture from this file.
	if (hevc && video.canPlayType('video/mp4; codecs="hvc1.2.4.L120.90"') === "") {
		issue = "failed";
		return;
	}
	video.setAttribute("disableremoteplayback", "");
	const detach = playability((value) => {
		issue = value;
	})(video);
	const release = videoSource(video, src, size, unavailable, revision);
	// A later poster acknowledgment must not restart playback.
	const current = revision;
	const cancel =
		settledPoster === current || untrack(() => clip.poster)
			? undefined
			: capturePoster(video, src, current, () => {
					settledPoster = current;
				});
	return () => {
		cancel?.();
		detach?.();
		release();
	};
};
</script>

<svelte:window
	onpagehide={() => {
		opened = false;
		issue = null;
	}}
/>

{#if !opened}
	<div><button type="button" onclick={() => (opened = true)}>Load video</button></div>
{:else}
	<!-- A failed HEVC player unmounts once, releasing its source and read budget.
		 A slow first frame leaves both players mounted so the next frame can clear the note. -->
	{#if !hevc || issue !== "failed"}
		<!-- svelte-ignore a11y_media_has_caption (Creator-generated media has no caption source.) -->
		<!-- biome-ignore lint/a11y/useMediaCaption: Creator-generated media has no caption source. -->
		<video
			controls
			playsinline
			preload="metadata"
			aria-label="Saved video playback"
			class={viewer}
			bind:readyState
			style:width={readyState
				? undefined
				: `min(100%, ${clip.width}px, ${(75 * clip.width) / clip.height}dvh)`}
			style:aspect-ratio={readyState ? undefined : `${clip.width} / ${clip.height}`}
			{@attach attach}
		></video>
	{/if}
	<p class={meta} role="status">
		{issue ? "This browser can't play this video. Download it to open it in another player." : ""}
	</p>
{/if}
