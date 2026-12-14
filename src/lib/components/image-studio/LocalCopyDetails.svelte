<script lang="ts">
import { privateSource } from "#lib/components/media/private-media.ts";
import type { StagedMediaDescriptor } from "#lib/shared/media-staging/descriptor.ts";
import type { LocalCopy } from "../studio/local-copy.svelte.ts";
import * as styles from "./local-copy-styles.ts";

let {
	copy,
	status,
	headingId,
	label = null,
}: {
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
	return `${format} · ${rounded} (${size.toLocaleString("en-US")} bytes)`;
});
</script>

<!-- The reference slot announces the cleaning status and offers Try again. Review repeats it as information. -->
<section class={styles.section} aria-labelledby={`${headingId}-local-copy`}>
	<h3 class={styles.heading} id={`${headingId}-local-copy`}>
		{label === null ? "Local copy" : `Local copy · ${label}`}
	</h3>
	<p class={styles.note}>
		{#if copy.cleaned}
			Siluet removes metadata from a separate copy on this computer when you attach the file.
		{:else}
			Metadata removal is off in Settings. Siluet checks the file on this computer.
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
				{stage.mime === "image/gif"
					? "The GIF keeps all comments and palette entries."
					: "The copy keeps its metadata, including any location, camera, authorship or AI-source tags."}
			</p>
		{:else if stage.transform === "reencoded-rotation"}
			<p class={styles.disclosure}>
				<strong>Re-encoded to apply rotation.</strong> The camera orientation was applied to the
				pixels and the image was saved once more as a JPEG at quality 95, which can soften fine
				detail.
			</p>
		{/if}
		{#if copy.cleaned && stage.mime === "image/gif"}
			<p class={styles.disclosure}>
				GIF comments are removed. Palette entries, including unused colors, stay in the cleaned
				copy.
			</p>
		{:else if copy.cleaned}
			<h4 class={styles.subheading} id={`${headingId}-survival`}>What survives cleanup</h4>
			<ul class={styles.list} aria-labelledby={`${headingId}-survival`}>
				<li>
					Removed: EXIF and GPS, XMP and IPTC including authorship and AI-source tags, comments,
					thumbnails, editing history and recognized embedded Content Credentials.
				</li>
				<li>
					Kept: an embedded ICC color profile, exactly. Its creator, copyright, creation date,
					device names, descriptions and private fields can survive.
				</li>
				<li>Watermarks in the picture itself survive.</li>
			</ul>
		{/if}
	{/if}
</section>
