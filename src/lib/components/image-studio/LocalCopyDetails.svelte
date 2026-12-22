<script lang="ts">
import { privateSource } from "#lib/components/media/private-media.ts";
import type { ImageReviewGuidance } from "#lib/shared/image-studio/review-guidance.ts";
import type { StagedMediaDescriptor } from "#lib/shared/media-staging/descriptor.ts";
import { grouped } from "#lib/shared/text.ts";
import type { LocalCopy } from "../studio/local-copy.svelte.ts";
import * as styles from "./local-copy-styles.ts";

let {
	guidance,
	copy,
	status,
	headingId,
	label = null,
}: {
	guidance: ImageReviewGuidance["localCopy"];
	copy: LocalCopy;
	status: string;
	headingId: string;
	/** The slot this copy fills, such as "reference 2" or "source image", named when the edit has several files. */
	label?: string | null;
} = $props();

const resource = (staged: StagedMediaDescriptor) => `/image/files/${staged.draft}/${staged.handle}`;
const caption = $derived.by(() => {
	if (!copy.stage) return "";
	const { mime, size } = copy.stage;
	const rounded =
		size < 1_000_000 ? `${(size / 1000).toFixed(1)} KB` : `${(size / 1_000_000).toFixed(2)} MB`;
	const format =
		mime === "image/gif"
			? "GIF"
			: mime === "image/webp"
				? "WebP"
				: mime === "image/png"
					? "PNG"
					: "JPEG";
	return `${format} · ${rounded} (${grouped(size)} bytes)`;
});
</script>

<!-- The reference slot announces the cleaning status and offers Try again. Review repeats it as information. -->
<section class={styles.section} aria-labelledby={`${headingId}-local-copy`}>
	<h3 class={styles.heading} id={`${headingId}-local-copy`}>
		{label === null ? "Local copy" : `Local copy · ${label}`}
	</h3>
	<p class={styles.note}>
		{#if copy.cleaned}
			{guidance.cleaned}
		{:else}
			{guidance.original}
			<a href="/settings/privacy">Change metadata removal</a>.
		{/if}
	</p>
	{#if status}
		<p class={copy.failed ? styles.failure : styles.note}>{status}</p>
	{/if}
	{#if copy.pending}
		<p class={styles.note}>{copy.cleaned ? "Cleaned; re-encoded if rotated" : "Not cleaned"}</p>
	{:else if copy.stage}
		{@const stage = copy.stage}
		<figure class={styles.figure}>
			<img
				class={styles.preview}
				data-source={resource(stage)}
				{@attach privateSource(resource(stage), stage.mime, "staged", {
					// A missing copy is unavailable; an interrupted read is not.
					failed: (unavailable) => {
						if (unavailable) copy.unavailable(stage);
					},
				})}
				alt={copy.cleaned ? "Cleaned local copy" : "Attached file"}
				onload={() => copy.loaded(stage)}
				onerror={() => copy.unavailable(stage)}
			>
			<figcaption class={styles.note}>{caption}</figcaption>
		</figure>
		{#if !copy.cleaned}
			<p class={styles.disclosure}>
				<strong>Not cleaned.</strong>
				{stage.mime === "image/gif" ? guidance.gifOriginal : guidance.keeps}
			</p>
		{:else if stage.transform === "reencoded-rotation"}
			<p class={styles.disclosure}>
				<strong>Re-encoded to apply rotation.</strong> {guidance.rotation}
			</p>
		{/if}
		{#if copy.cleaned && stage.mime === "image/gif"}
			<p class={styles.disclosure}>
				{guidance.gif}
			</p>
		{:else if copy.cleaned}
			<h4 class={styles.subheading} id={`${headingId}-survival`}>What survives cleanup</h4>
			<ul class={styles.list} aria-labelledby={`${headingId}-survival`}>
				<li>
					{guidance.removed}
				</li>
				<li>
					{guidance.kept}
				</li>
				<li>{guidance.watermarks}</li>
			</ul>
		{/if}
	{/if}
</section>
