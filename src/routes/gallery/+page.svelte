<script lang="ts">
import { tick } from "svelte";
import { byDay, joinItems } from "#lib/jobs/gallery.ts";
import { followJobs, jobsKey } from "#lib/jobs/live.svelte.ts";
import type { GalleryItem } from "#lib/jobs/types.ts";
import Thumbnail from "#lib/media/Thumbnail.svelte";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import { invalidate, preloadData, pushState, replaceState } from "$app/navigation";
import { page } from "$app/state";
import type { PageProps } from "./$types";
import FileDialog from "./FileDialog.svelte";

let { data }: PageProps = $props();
/** Files read before the newest page was read again, and from older pages. */
let earlier = $state.raw<GalleryItem[]>([]);
let removed = $state.raw<string[]>([]);
/** Set once the list goes on from another place than the newest page. */
let oldest = $state.raw<{ next?: string }>();
let loading = $state(false);
let failed = $state(false);

const items = $derived(joinItems(earlier, data.items).filter(({ id }) => !removed.includes(id)));
const next = $derived((oldest ?? data).next);
const days = $derived(byDay(items, Date.now()));

// A job that changes state may have saved new files.
followJobs(
	() => [],
	async () => {
		earlier = joinItems(earlier, data.items);
		oldest ??= { next: data.next };
		await invalidate(jobsKey, true);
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
	earlier = joinItems(earlier, older.items);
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
	if (last && !file) void tick().then(() => document.getElementById(`file-${last}`)?.focus());
});

const show = ({ id }: GalleryItem) => replaceState("", { file: id });

function takeOut(item: GalleryItem) {
	const beside = items[at + 1] ?? items[at - 1];
	removed = [...removed, item.id];
	if (beside) show(beside);
	else history.back();
}
</script>

<svelte:head><title>Gallery · Siluet</title></svelte:head>
<h1>Gallery</h1>
{#if items.length}
	{#each days as day (day.day)}
		<section class={css({ marginBlockStart: "1.5rem" })} aria-label={day.label}>
			<h2
				class={css({
					marginBlockEnd: "0.6rem",
					color: "muted",
					font: "650 0.9rem / 1.4 system-ui, sans-serif",
					letterSpacing: "normal",
				})}
			>
				{day.label}
			</h2>
			<ul
				class={css({
					display: "grid",
					gridTemplateColumns: "repeat(auto-fill, minmax(min(13rem, 44%), 1fr))",
					gap: "0.6rem",
					margin: 0,
					padding: 0,
					listStyle: "none",
				})}
			>
				{#each day.items as item (item.id)}
					<li>
						<button
							type="button"
							id={`file-${item.id}`}
							class={css({
								display: "block",
								width: "100%",
								aspectRatio: "1",
								padding: 0,
								overflow: "hidden",
								border: "1px solid {colors.line}",
								borderRadius: "10px",
								background: "surface",
								_hover: { borderColor: "accent" },
							})}
							aria-label={`Open ${item.name}`}
							onclick={() => pushState("", { file: item.id })}
						>
							<Thumbnail {item} />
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
		Finished images and videos are saved here on this computer. They stay until you remove them,
		also after the provider deletes its copy.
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
