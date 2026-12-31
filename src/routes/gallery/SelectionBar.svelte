<script lang="ts">
import type { GalleryItem } from "#lib/core/contract.ts";
import { maxDownloadFiles } from "#lib/core/media.ts";
import { sizeText } from "#lib/jobs/words.ts";
import { downloadFiles } from "#lib/media/download.ts";
import { toolAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";

/** Shows what is selected in Gallery, and downloads it. */
let {
	items,
	chosen,
	onchoose,
	onclose,
}: {
	/** The files that are shown. */
	items: GalleryItem[];
	chosen: GalleryItem[];
	onchoose: (ids: string[]) => void;
	onclose: () => void;
} = $props();
let pending = $state(false);
let problem = $state("");

const most = $derived(Math.min(items.length, maxDownloadFiles));
const isFull = $derived(chosen.length >= maxDownloadFiles);
const total = $derived(sizeText(chosen.reduce((sum, { size }) => sum + size, 0)));

async function download() {
	if (pending || !chosen.length) return;
	pending = true;
	problem = "";
	try {
		const refusal = await downloadFiles(chosen.map(({ id }) => id));
		if (!refusal) return onclose();
		const { message, unavailable } = refusal;
		problem = message;
		if (unavailable) {
			const others = chosen.flatMap(({ id }) => (unavailable.includes(id) ? [] : id));
			if (others.length) problem += " The other files are still selected.";
			onchoose(others);
		}
	} catch {
		problem = "The download did not start. Try again.";
	} finally {
		pending = false;
	}
}
</script>

<section
	aria-label="Selected files"
	class={css({
		position: "sticky",
		insetBlockStart: 0,
		zIndex: 2,
		display: "flex",
		flexWrap: "wrap",
		alignItems: "center",
		gap: "0.5rem 1rem",
		marginBlockStart: "1rem",
		marginInline: "calc(-1 * var(--gutter))",
		paddingBlock: "0.6rem",
		paddingInline: "var(--gutter)",
		borderBlock: "1px solid {colors.line}",
		background: "surface",
	})}
>
	<p class={css({ flex: "1 1 14rem", fontVariantNumeric: "tabular-nums" })} role="status">
		{#if chosen.length}
			<strong>{chosen.length} {chosen.length === 1 ? "file" : "files"}, {total}</strong>
		{:else}
			Choose files to download.
		{/if}
		<span class={css({ color: "muted", fontSize: "0.85rem" })}>
			{isFull ? "This is the most for one download." : `Up to ${maxDownloadFiles} at once.`}
		</span>
	</p>
	<div class={css({ display: "flex", flexWrap: "wrap", gap: "0.5rem" })}>
		<button
			type="button"
			class={[toolAction, css({ height: "44px" })]}
			onclick={() => onchoose(chosen.length < most ? items.slice(0, most).map(({ id }) => id) : [])}
			{@attach (button) => button.focus()}
		>
			{chosen.length < most ? "Select all" : "Select none"}
		</button>
		<button
			type="button"
			class={[
				studioButton(),
				css({
					minHeight: "44px",
					"&[aria-disabled=true]": { background: "field", color: "muted", cursor: "default" },
				}),
			]}
			aria-disabled={pending || !chosen.length}
			onclick={download}
		>
			Download
		</button>
		<button type="button" class={[toolAction, css({ height: "44px" })]} onclick={onclose}>
			Cancel
		</button>
	</div>
	{#if problem}
		<p
			class={css({
				width: "100%",
				color: "danger",
				fontSize: "0.85rem",
				overflowWrap: "anywhere",
			})}
			role="alert"
		>
			{problem}
		</p>
	{/if}
</section>
