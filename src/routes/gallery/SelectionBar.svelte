<script lang="ts">
import { onDestroy, tick } from "svelte";
import type { GalleryItem } from "#lib/core/contract.ts";
import { maxDownloadFiles } from "#lib/core/media.ts";
import { sizeText } from "#lib/jobs/words.ts";
import { downloadFiles } from "#lib/media/download.ts";
import { countUse } from "#lib/session/use.ts";
import { toolAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";

/** Shows what is selected in Gallery, and downloads it. */
let {
	items,
	chosen,
	hasMore,
	checking = $bindable(false),
	onchoose,
	onclose,
}: {
	/** The files that are shown. */
	items: GalleryItem[];
	chosen: GalleryItem[];
	/** Whether older files are not shown yet. */
	hasMore: boolean;
	/** While the server looks at the files, the selection stays as it is. */
	checking?: boolean;
	onchoose: (ids: string[]) => void;
	onclose: () => void;
} = $props();

const cancelled = new AbortController();
// Cancel, Escape and leaving the page all take the bar away.
onDestroy(() => cancelled.abort());

const most = $derived(Math.min(items.length, maxDownloadFiles));
const isFull = $derived(chosen.length >= maxDownloadFiles);
const ids = $derived(chosen.map(({ id }) => id));
const selection = $derived(ids.join());
/** Why the last download did not start. It goes away once the selection changes. */
let problem = $derived<string>(selection && "");
const total = $derived(sizeText(chosen.reduce((sum, { size }) => sum + size, 0)));

async function download() {
	if (checking || !chosen.length) return;
	const { signal } = cancelled;
	checking = true;
	problem = "";
	try {
		const refusal = await downloadFiles(ids, signal);
		if (signal.aborted) return;
		if (!refusal) return onclose();
		const { message, unavailable = [] } = refusal;
		const others = ids.filter((id) => !unavailable.includes(id));
		const isLess = !!others.length && others.length < ids.length;
		onchoose(others);
		// The change of the selection clears it first.
		await tick();
		problem = isLess ? `${message} The other files are still selected.` : message;
	} catch {
		if (!signal.aborted) problem = "The download did not start. Try again.";
	} finally {
		if (!signal.aborted) checking = false;
	}
}

/** Keeps what is chosen, and adds the newest of the others. */
function chooseAll() {
	if (checking) return;
	countUse();
	if (chosen.length >= most) return onchoose([]);
	const others = items.filter((item) => !chosen.includes(item));
	onchoose([...chosen, ...others].slice(0, most).map(({ id }) => id));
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
	<p
		class={css({ flex: "1 1 14rem", fontVariantNumeric: "tabular-nums" })}
		id="selection-status"
		role="status"
	>
		{#if checking}
			<strong>Checking files…</strong>
		{:else if chosen.length}
			<strong>{chosen.length} {chosen.length === 1 ? "file" : "files"}, {total}</strong>
		{:else}
			Choose files to download.
		{/if}
		{#if !checking}
			<span class={css({ color: "muted", fontSize: "0.85rem" })}>
				{isFull ? "This is the most for one download." : `Up to ${maxDownloadFiles} at once.`}
			</span>
		{/if}
	</p>
	<div class={css({ display: "flex", flexWrap: "wrap", gap: "0.5rem" })}>
		<button
			type="button"
			class={[toolAction, css({ height: "44px" })]}
			aria-disabled={checking}
			onclick={chooseAll}
			{@attach (button) => button.focus()}
		>
			{chosen.length >= most ? "Select none" : hasMore ? "Select all shown" : "Select all"}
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
			aria-disabled={checking || !chosen.length}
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
