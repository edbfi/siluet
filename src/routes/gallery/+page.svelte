<script module lang="ts">
import type { GalleryItem } from "#lib/core/contract.ts";
import { libraryView } from "#lib/jobs/library.svelte.ts";

type View = { size: number; picked: GalleryItem[] | null };
const openGallery = libraryView<GalleryItem, View>("gallery", ({ id }) => id);
</script>

<script lang="ts">
import { onDestroy, tick, untrack } from "svelte";
import Icon from "#lib/components/Icon.svelte";
import { maxDownloadFiles } from "#lib/core/media.ts";
import { byDay, selection } from "#lib/jobs/gallery.ts";
import LibraryTools from "#lib/jobs/LibraryTools.svelte";
import { requestPage } from "#lib/jobs/library.ts";
import OlderResults from "#lib/jobs/OlderResults.svelte";
import { fileLabel } from "#lib/jobs/words.ts";
import Thumbnail from "#lib/media/Thumbnail.svelte";
import { countUse } from "#lib/session/use.ts";
import { toolAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { afterNavigate, goto, pushState, replaceState } from "$app/navigation";
import { page } from "$app/state";
import type { PageProps } from "./$types";
import Comparison from "./Comparison.svelte";
import FileDialog from "./FileDialog.svelte";
import SelectionBar from "./SelectionBar.svelte";

let { data }: PageProps = $props();
let size = $state(15);
let picked = $state.raw<GalleryItem[] | null>(null);
let checking = $state(false);
let comparing = $state(false);
let notice = $state("");
let selectButton = $state<HTMLButtonElement>();
let verify: AbortController | undefined;
onDestroy(() => verify?.abort());

const list = openGallery(
	untrack(() => data),
	{
		capture: () => ({ size, picked }),
		restore: (state) => {
			size = state.size;
			picked = state.picked;
			void checkSelection(false);
		},
		clear: () => {
			verify?.abort();
			picked = null;
			checking = comparing = false;
			notice = "";
		},
		filesChanged: () => {
			if (!checking) void checkSelection(false);
		},
		openFile: () => page.state.file ?? page.url.searchParams.get("file") ?? undefined,
	},
);
const items = $derived(list.items);
const days = $derived(byDay(items, Date.now()));
const linked = $derived(page.url.searchParams.get("file"));
const file = $derived(page.state.file ?? linked);
const at = $derived(items.findIndex(({ id }) => id === file));
const current = $derived(items[at]);
const siblings = $derived(
	current?.job ? items.filter(({ job }) => job === current.job) : current ? [current] : [],
);

afterNavigate(() => {
	if (file && !current) void list.find(file);
});

// Keep the next step available at either edge without mounting the whole library.
$effect(() => {
	if (!current || list.problem || list.busy) return;
	if (list.next && (at === items.length - 1 || (current.job && items.at(-1)?.job === current.job)))
		void untrack(() => list.move({ after: list.next }, false));
	else if (list.previous && (at === 0 || (current.job && items[0]?.job === current.job)))
		void untrack(() => list.move({ before: list.previous }, false));
});

let opened: string | undefined;
$effect(() => {
	const last = opened;
	opened = current?.id;
	if (opened && opened !== last) countUse();
	if (last && !file) void tick().then(() => document.getElementById(`file-${last}`)?.focus());
});
const show = ({ id }: GalleryItem) => replaceState("", { file: id });
function close() {
	if (linked) void goto("/gallery", { replace: true });
	else history.back();
}

function takeOut(item: GalleryItem) {
	const beside = items[at + 1] ?? items[at - 1];
	if (beside) void show(beside);
	else close();
	list.remove(item.id);
}

const chosen = $derived(picked ?? []);
const ids = $derived(new Set(chosen.map(({ id }) => id)));
const isFull = $derived(chosen.length >= maxDownloadFiles);
function choose(next: string[]) {
	notice = "";
	picked = selection(next, chosen, items);
}
function toggle({ id }: GalleryItem) {
	if (checking) return;
	countUse();
	if (ids.has(id)) choose([...ids].filter((other) => other !== id));
	else if (!isFull) choose([...ids, id]);
}
async function stopSelecting() {
	verify?.abort();
	picked = null;
	checking = false;
	notice = "";
	await tick();
	selectButton?.focus();
}

// A selection can outlive every page the files came from.
async function checkSelection(open: boolean) {
	const selected = picked;
	if (!selected?.length) return;
	verify?.abort();
	verify = new AbortController();
	const { signal } = verify;
	if (open) {
		notice = "";
		checking = true;
	}
	try {
		const result = await requestPage<GalleryItem>(
			{ view: "gallery", filters: {}, ids: selected.map((item) => item.id) },
			signal,
			!open,
		);
		if (signal.aborted || selected !== picked || (!open && checking)) return;
		const present = new Set(result.items.map((item) => item.id));
		if (present.size !== selected.length) {
			comparing = false;
			picked = selected.filter((item) => present.has(item.id));
			notice = "Some selected files are no longer in Gallery.";
		} else if (open) comparing = true;
	} catch {
		if (open && !signal.aborted) notice = "Could not check the images. Try again.";
	} finally {
		if (open && !signal.aborted) checking = false;
	}
}
</script>

<svelte:window
	onkeydown={(event) => {
		if (picked && !comparing && event.key === "Escape" && !event.defaultPrevented)
			void stopSelecting();
	}}
/>

<svelte:head><title>Gallery · Siluet</title></svelte:head>
<LibraryTools {list} providers={data.providers}>
	{#if items.length}
		{#if !picked}
			<button
				bind:this={selectButton}
				type="button"
				class={[toolAction, css({ flex: "none", height: "44px" })]}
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
</LibraryTools>
{#if picked}
	<SelectionBar
		{items}
		{chosen}
		hasMore={!!list.next || !!list.previous || !!list.count}
		bind:checking
		onchoose={choose}
		onclose={stopSelecting}
		oncompare={() => checkSelection(true)}
		{notice}
	/>
{/if}
{#if items.length}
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
					{const isOver = $derived(!!picked && isFull && !ids.has(item.id))}
					<li data-library-item>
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
							aria-pressed={picked ? ids.has(item.id) : undefined}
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
									data-chosen={ids.has(item.id) || undefined}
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
{:else if !list.count && !list.busy && !list.problem}
	<p class={css({ marginBlockStart: "0.75rem", color: "muted", maxWidth: "60ch" })}>
		Files from <a class={css({ color: "accent" })} href="/image">Image Studio</a> and
		<a class={css({ color: "accent" })} href="/video">Video Studio</a> stay on this computer until
		you remove them, even after the provider deletes its copy.
	</p>
{/if}
<OlderResults {list} />
{#if current}
	<FileDialog
		item={current}
		files={siblings}
		previous={items[at - 1]}
		next={items[at + 1]}
		onshow={show}
		onclose={close}
		onremoved={takeOut}
	/>
{/if}
{#if comparing && chosen[0] && chosen[1]}
	<Comparison first={chosen[0]} second={chosen[1]} onclose={() => (comparing = false)} />
{/if}
