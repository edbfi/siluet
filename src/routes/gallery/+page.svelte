<script lang="ts">
import { tick } from "svelte";
import Icon from "#lib/components/Icon.svelte";
import type { GalleryItem, GalleryPage } from "#lib/core/contract.ts";
import { maxDownloadFiles } from "#lib/core/media.ts";
import { byDay, joinPages } from "#lib/jobs/gallery.ts";
import { jobsKey } from "#lib/jobs/keys.ts";
import { followJobs } from "#lib/jobs/live.svelte.ts";
import { fileLabel } from "#lib/jobs/words.ts";
import Thumbnail from "#lib/media/Thumbnail.svelte";
import { countUse } from "#lib/session/use.ts";
import { toolAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import { invalidate, preloadData, pushState, replaceState } from "$app/navigation";
import { page } from "$app/state";
import type { PageProps } from "./$types";
import FileDialog from "./FileDialog.svelte";
import SelectionBar from "./SelectionBar.svelte";

let { data }: PageProps = $props();
/** Files read before the newest page was read again, and from older pages. */
let earlier = $state.raw<GalleryPage>({ items: [], deletion: "" });
let removed = $state.raw<string[]>([]);
/** Set once the list goes on from another place than the newest page. */
let oldest = $state.raw<{ next?: string }>();
let loading = $state(false);
let failed = $state(false);
let size = $state(15);

const joined = $derived(joinPages(data.deletion, earlier, data));
const items = $derived(joined.items.filter(({ id }) => !removed.includes(id)));
const next = $derived((oldest ?? data).next);
const days = $derived(byDay(items, Date.now()));

// A job that changes may have saved new files.
followJobs(
	() => [],
	async () => {
		earlier = joined;
		oldest ??= { next: data.next };
		await invalidate(jobsKey, true);
		// Without the prompts that were deleted, if that is why it was read again.
		earlier = joined;
	},
);

async function loadMore() {
	if (loading || !next) return;
	loading = true;
	failed = false;
	const result = await preloadData(`/gallery?after=${encodeURIComponent(next)}`);
	loading = false;
	if (result.type !== "loaded" || result.status !== 200) {
		failed = true;
		return;
	}
	const older = result.data as PageProps["data"];
	earlier = joinPages(data.deletion, earlier, older);
	oldest = { next: older.next };
}

const at = $derived(items.findIndex(({ id }) => id === page.state.file));
const current = $derived(items[at]);
const siblings = $derived(
	current?.job ? items.filter(({ job }) => job === current.job) : current ? [current] : [],
);

// The files of one job can go on in the next page.
$effect(() => {
	if (current?.job && next && !failed && items.at(-1)?.job === current.job) void loadMore();
});

// Back and Close both end here. The keyboard goes on from the file that was open.
let opened: string | undefined;
$effect(() => {
	const { file } = page.state;
	const last = opened;
	opened = file;
	if (file && file !== last) countUse();
	if (last && !file) void tick().then(() => document.getElementById(`file-${last}`)?.focus());
});

const show = ({ id }: GalleryItem) => replaceState("", { file: id });

function takeOut(item: GalleryItem) {
	const beside = items[at + 1] ?? items[at - 1];
	removed = [...removed, item.id];
	if (beside) show(beside);
	else history.back();
}

/** The IDs of the files to download, while they are being chosen. */
let picked = $state.raw<string[] | null>(null);
const chosen = $derived(items.filter(({ id }) => picked?.includes(id)));
/** While the server looks at them, they stay as they are. */
let checking = $state(false);
const isFull = $derived(chosen.length >= maxDownloadFiles);
let selectButton = $state<HTMLButtonElement>();

function toggle({ id }: GalleryItem) {
	if (checking) return;
	countUse();
	const ids = chosen.map((item) => item.id);
	if (ids.includes(id)) picked = ids.filter((other) => other !== id);
	else if (!isFull) picked = [...ids, id];
}
async function stopSelecting() {
	picked = null;
	checking = false;
	await tick();
	selectButton?.focus();
}
</script>

<svelte:window
	onkeydown={(event) => {
		// The menu closes with the same key.
		if (picked && event.key === "Escape" && !event.defaultPrevented) void stopSelecting();
	}}
/>

<svelte:head><title>Gallery · Siluet</title></svelte:head>

<header
	class={css({
		display: "flex",
		alignItems: "center",
		justifyContent: "space-between",
		// On a phone, the heading, Select and the slider share one line.
		gap: "0.5rem clamp(0.5rem, 2vw, 1rem)",
		flexWrap: "wrap",
	})}
>
	<h1>Gallery</h1>
	{#if items.length}
		{#if !picked}
			<button
				bind:this={selectButton}
				type="button"
				class={[toolAction, css({ flex: "none", height: "44px", marginInlineStart: "auto" })]}
				onclick={() => (picked = [])}
			>
				Select
			</button>
		{/if}
		<label class={css({ display: "flex", alignItems: "center", gap: "0.5rem", color: "muted" })}>
			<Icon name="gallery" />
			<input
				class={css({
					padding: 0,
					width: "clamp(5rem,14vw,11rem)",
					height: "44px",
					cursor: "pointer",
				})}
				aria-label="Thumbnail size"
				type="range"
				min="7"
				max="26"
				bind:value={size}
			>
			<Icon name="image" />
		</label>
	{/if}
</header>
{#if items.length}
	{#if picked}
		<SelectionBar
			{items}
			{chosen}
			hasMore={!!next}
			bind:checking
			onchoose={(ids) => (picked = ids)}
			onclose={stopSelecting}
		/>
	{/if}
	{#each days as day (day.day)}
		<section class={css({ marginBlockStart: "1.5rem" })} aria-label={day.label}>
			<h2
				class={css({
					marginBlockEnd: "0.6rem",
					color: "muted",
					font: "550 1rem / 1.4 {fonts.body}",
					letterSpacing: "normal",
				})}
			>
				{day.label}
			</h2>
			<ul
				style:--tile={`${size}rem`}
				class={css({
					display: "grid",
					gridTemplateColumns: "repeat(auto-fill, minmax(min(var(--tile), 100%), 1fr))",
					"@media (max-width: 540px)": {
						gridTemplateColumns:
							"repeat(auto-fill, minmax(min(calc(var(--tile) * 0.55), 100%), 1fr))",
					},
					gap: "0.6rem",
					margin: 0,
					padding: 0,
					listStyle: "none",
				})}
			>
				{#each day.items as item (item.id)}
					{const isOver = $derived(!!picked && isFull && !chosen.includes(item))}
					<li>
						<button
							type="button"
							id={`file-${item.id}`}
							class={css({
								position: "relative",
								display: "block",
								width: "100%",
								aspectRatio: "4 / 3",
								padding: 0,
								overflow: "hidden",
								border: "1px solid {colors.line}",
								borderRadius: "10px",
								background: "surface",
								_focusVisible: { outlineOffset: "2px" },
								_hover: { borderColor: "accent" },
								// Focus scrolls a tile out from under the bar.
								"&[aria-pressed]": { scrollMarginBlock: "9rem 1rem" },
								"&[aria-pressed=true]": {
									borderColor: "accent",
									boxShadow: "0 0 0 2px {colors.accent}",
									_focusVisible: { outlineOffset: "5px" },
								},
								"&[data-over]": { cursor: "not-allowed", "& > *": { opacity: 0.4 } },
							})}
							aria-label={`${picked ? "Select" : "Open"} ${fileLabel(item, item)}`}
							aria-pressed={picked ? chosen.includes(item) : undefined}
							aria-disabled={isOver || (!!picked && checking) || undefined}
							aria-describedby={isOver ? "selection-status" : undefined}
							data-over={isOver || undefined}
							title={isOver
								? `${maxDownloadFiles} files are the most for one download`
								: item.promptLine}
							onclick={() => (picked ? toggle(item) : pushState("", { file: item.id }))}
						>
							<Thumbnail {item} />
							{#if picked}
								<span
									class={css({
										position: "absolute",
										insetBlockStart: "0.4rem",
										insetInlineEnd: "0.4rem",
										display: "grid",
										placeItems: "center",
										width: "1.5rem",
										height: "1.5rem",
										border: "2px solid {colors.overlayInk}",
										borderRadius: "50%",
										background: "overlay",
										color: "transparent",
										pointerEvents: "none",
										"& svg": { width: "1rem", height: "1rem", strokeWidth: 2.5 },
										"&[data-chosen]": { background: "accent", color: "accentInk" },
									})}
									data-chosen={chosen.includes(item) || undefined}
								>
									<Icon name="check" />
								</span>
							{/if}
						</button>
					</li>
				{/each}
			</ul>
		</section>
	{/each}
	{#if next}
		<div
			class={css({
				display: "grid",
				justifyItems: "center",
				gap: "0.5rem",
				marginBlockStart: "1.5rem",
			})}
		>
			<button
				type="button"
				class={[studioButton({ appearance: "secondary" }), css({ minHeight: "44px" })]}
				aria-disabled={loading}
				onclick={loadMore}
			>
				{loading ? "Loading…" : "Load more"}
			</button>
			{#if failed}
				<p class={css({ color: "danger" })} role="alert">
					Older files could not be read. Try again.
				</p>
			{/if}
		</div>
	{/if}
{:else}
	<p class={css({ marginBlockStart: "0.75rem", color: "muted", maxWidth: "60ch" })}>
		Files from <a class={css({ color: "accent" })} href="/image">Image Studio</a> and
		<a class={css({ color: "accent" })} href="/video">Video Studio</a> stay on this computer until
		you remove them, even after the provider deletes its copy.
	</p>
{/if}
{#if current}
	<FileDialog
		item={current}
		files={siblings}
		previous={items[at - 1]}
		next={items[at + 1]}
		onshow={show}
		onclose={() => history.back()}
		onremoved={takeOut}
	/>
{/if}
