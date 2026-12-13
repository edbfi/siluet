<script lang="ts">
import type { Attachment } from "svelte/attachments";
import { privateSource } from "#lib/components/media/private-media.ts";
import { meta, viewer } from "./gallery-styles";
import { type PlaybackIssue, playability } from "./playability";

let {
	src,
	hevc,
	unavailable,
}: {
	src: string;
	hevc: boolean;
	unavailable: () => void;
} = $props();

let issue = $state<PlaybackIssue>(null);
const attach: Attachment<HTMLVideoElement> = (video) => {
	// Probe Main 10 before reserving a private read. A positive or inconclusive
	// answer still needs an actual picture from this file.
	if (hevc && video.canPlayType('video/mp4; codecs="hvc1.2.4.L120.90"') === "") {
		issue = "failed";
		return;
	}
	if (hevc) video.setAttribute("disableremoteplayback", "");
	const detach = playability((value) => {
		issue = value;
	})(video);
	const release = privateSource(src, "video/mp4", "video", { failed: unavailable })(video);
	return () => {
		detach?.();
		release?.();
		if (hevc) video.load();
	};
};
</script>

<!-- A failed HEVC player unmounts once, releasing its blob and read budget.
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
		{@attach attach}
	></video>
{/if}
<p class={meta} role="status">
	{issue ? "This browser can't play this video. Download it to open it in another player." : ""}
</p>
