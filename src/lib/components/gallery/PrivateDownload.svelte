<script lang="ts">
import { onDestroy } from "svelte";
import {
	downloadPrivate,
	type MediaKind,
	MediaUnavailable,
} from "#lib/components/media/private-media.ts";
import { link, download as styles } from "./gallery-styles.ts";

/**
 * A Gallery Download link that reads the authenticated file and says so while it does. An image
 * passes its saved `size`, which its download reserves instead of the image limit.
 */
let {
	src,
	mime,
	kind,
	name,
	label,
	size,
	fresh = false,
	onunavailable,
}: {
	src: string;
	mime: string;
	kind: MediaKind;
	name: string;
	label: string;
	size?: number;
	fresh?: boolean;
	onunavailable?: () => void;
} = $props();
// The detail page can switch series while a private read is pending.
let mounted = true;
onDestroy(() => {
	mounted = false;
});
const downloadUrl = $derived(`${src}?download=1`);
let phase = $state<"idle" | "pending" | "failed" | "unavailable">("idle");
// The link itself offers the retry, so focus stays where the owner pressed.
const text = $derived(
	phase === "failed" ? `Retry ${label[0].toLowerCase()}${label.slice(1)}` : label,
);
async function start(event: MouseEvent) {
	event.preventDefault();
	// A second click while the file is read changes nothing; `downloadPrivate` would join it.
	if (phase === "pending") return;
	phase = "pending";
	try {
		// Panels share a manifest. Read it again even while the preview is still displayed.
		await downloadPrivate(fresh ? downloadUrl : src, mime, kind, name, size);
		phase = "idle";
	} catch (error) {
		if (!mounted) return;
		phase = error instanceof MediaUnavailable ? "unavailable" : "failed";
		if (phase === "unavailable") onunavailable?.();
	}
}
</script>

<div class={styles.group}>
	<a
		class={[link, styles.pending]}
		href={downloadUrl}
		download={name}
		aria-busy={phase === "pending" ? "true" : undefined}
		onclick={start}
		>{text}</a
	>
	<!-- Always rendered, so assistive tech announces the change; empty while idle. -->
	<p class={styles.status} role="status">{phase === "pending" ? "Preparing download…" : ""}</p>
	{#if phase === "failed"}
		<p class={styles.failed} role="alert">The download could not start.</p>
	{:else if phase === "unavailable"}
		<p class={styles.failed} role="alert">This file is no longer available.</p>
	{/if}
</div>
