<script lang="ts">
import { onDestroy } from "svelte";
import { prefersReducedMotion } from "svelte/motion";
import { MediaQuery } from "svelte/reactivity";
import { isMoving } from "#lib/activity/activity.ts";
import ProgressRing from "#lib/activity/ProgressRing.svelte";
import dusk from "#lib/assets/after-dusk.webp";
import dawn from "#lib/assets/temple-at-dawn.webp";
import Icon from "#lib/components/Icon.svelte";
import type { Filling, JobSummary } from "#lib/core/contract.ts";
import { type MediaItem, shownAs } from "#lib/core/media.ts";
import type { OutputKind } from "#lib/core/model.ts";
import { downloadFiles } from "#lib/media/download.ts";
import { countUse } from "#lib/session/use.ts";
import { iconAction, textAction, toolAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { invalidate, preloadData } from "$app/navigation";
import { counterpart } from "./compare.ts";
import { jobsKey } from "./keys.ts";
import RecentTile from "./RecentTile.svelte";
import ResultView from "./ResultView.svelte";
import UseMenu from "./UseMenu.svelte";
import { nameOf, timeText } from "./words.ts";
import { getWorkspace } from "./workspace.svelte.ts";

let {
	jobs,
	failed,
	output,
	onretry,
	onfill,
}: {
	/** Absent until they have been read. */
	jobs?: JobSummary[];
	failed: boolean;
	output: OutputKind;
	onretry: () => void;
	onfill: () => void;
} = $props();

const workspace = getWorkspace();
const id = $props.id();
const jobPath = (job: JobSummary) => `/jobs/${encodeURIComponent(job.job)}`;
// A provider may return a still and a clip together. Lead with the kind this studio makes.
const ordered = $derived(
	jobs?.map((job) => ({
		...job,
		files: job.files.toSorted(
			(a, b) => Number(shownAs(b.type) === output) - Number(shownAs(a.type) === output),
		),
	})),
);
const results = $derived(
	(ordered ?? []).flatMap((job) => job.files.map((item) => ({ job, item }))),
);
/** Jobs that this page shows without a file. The picture of one is new when it comes. */
const worked = new Set<string>();
$effect(() => {
	for (const { job, files } of ordered ?? [])
		if (files.length) worked.delete(job);
		else worked.add(job);
});
const moving = $derived(ordered?.find(isMoving));
let selected = $state<string>();
let reference = $state<string>();
let side = $state(false);
let view = $state<ReturnType<typeof ResultView>>();
let busy = $state(false);
let issue = $state("");
let strip = $state<HTMLUListElement>();
let list: HTMLElement;
/** Brings the newest jobs into view, with the preview above them. */
export function reveal() {
	const behavior = prefersReducedMotion.current ? "auto" : "smooth";
	strip?.scrollTo({ left: 0 });
	list.focus({ preventScroll: true });
	list.scrollIntoView({ block: "center", behavior });
}
let closed = false;
onDestroy(() => {
	closed = true;
});

// Follow new results until the owner picks one. Polling can reorder the strip.
const current = $derived(results.find(({ item }) => item.id === selected) ?? results.at(0));
const index = $derived(current ? results.indexOf(current) : -1);
const image = $derived(current && shownAs(current.item.type) === "image");
const other = $derived(image && current ? counterpart(results, current)?.item : undefined);
const pinned = $derived(
	image && reference !== current?.item.id
		? results.find(({ item }) => item.id === reference)?.item
		: undefined,
);
const portrait = new MediaQuery("(max-width: 520px) and (orientation: portrait)");
const layout = $derived(!pinned || !side ? "slider" : portrait.current ? "stack" : "side");
const splitLabel = $derived(portrait.current ? "Stack images" : "Side by side");
const example = $derived(jobs?.length === 0 && !failed);

function pick(file: MediaItem) {
	countUse();
	if (file.id === pinned?.id) reference = current?.item.id;
	if (shownAs(file.type) !== "image") reference = undefined;
	selected = file.id;
	issue = "";
}
function step(by: number) {
	const next = results[index + by];
	if (!next) return;
	pick(next.item);
	strip?.querySelectorAll("button")[index]?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
function compare() {
	selected = current?.item.id;
	reference = pinned ? undefined : other?.id;
	side = false;
}

async function act(action: "download" | "fill") {
	if (!current || busy) return;
	const { job, item } = current;
	busy = true;
	issue = "";
	try {
		if (action === "download") {
			issue = (await downloadFiles([item.id]))?.message ?? "";
			return;
		}
		selected = item.id;
		const before = workspace.draft(output);
		// SvelteKit keeps a page it read ahead, and its prompt can be deleted meanwhile. So neither use
		// an earlier one nor leave this one behind.
		await invalidate(jobsKey, true);
		const page = await preloadData(jobPath(job));
		void invalidate(jobsKey, true);
		if (closed || current?.item.id !== item.id) return;
		// Someone who edits the draft meanwhile keeps it. A file that finishes loading is no edit.
		const now = workspace.draft(output);
		const edits = ["model", "values", "leftOut", "json", "jobs"] as const;
		if (edits.some((name) => now[name] !== before[name])) return;
		if (page.type !== "loaded" || page.status !== 200) {
			issue = "The job could not be read.";
			return;
		}
		const filling: Filling | undefined = page.data.again;
		if (filling?.output !== output) {
			issue = "Open the job to use its settings.";
			return;
		}
		workspace.fill(filling);
		onfill();
	} catch {
		issue = action === "download" ? "The download could not start." : "The job could not be read.";
	} finally {
		busy = false;
	}
}

const line = css({
	display: "flex",
	alignItems: "center",
	justifyContent: "space-between",
	gap: "0.5rem",
	minWidth: 0,
});
const tools = css({
	display: "flex",
	alignItems: "center",
	gap: "0.35rem",
	flex: "none",
	fontSize: "0.8rem",
	color: "muted",
	fontVariantNumeric: "tabular-nums",
});
const muted = css({ fontSize: "0.85rem", color: "muted" });
</script>

<section
	class={css({
		display: "grid",
		height: "100%",
		gridTemplateColumns: "minmax(0,1fr)",
		gridTemplateRows: "auto minmax(0,1fr) auto",
		gap: "0.875rem",
		minWidth: 0,
		minHeight: 0,
		paddingBlock: "clamp(0.75rem,2.4vh,1.5rem) 1.25rem",
		"@media (min-width:901px) and (max-height:740px)": { gap: "0.5rem", paddingBlock: "0.75rem" },
		"@media (max-width: 900px)": {
			height: "auto",
			gridTemplateRows: "auto clamp(14rem,58vw,65vh) auto",
			"&[data-stacked]": { gridTemplateRows: "auto clamp(20rem, 120vw, 75svh) auto" },
		},
	})}
	data-stacked={layout === "stack" || undefined}
	aria-label="Preview"
>
	<header
		class={[
			line,
			// Beside the named actions, a narrow preview has no room for a readable heading.
			css({
				"@media (max-width: 1200px)": {
					flexWrap: "wrap",
					rowGap: "0.35rem",
					"& > :first-child": { flex: "1 0 100%" },
				},
			}),
		]}
	>
		<div
			class={css({
				display: "flex",
				alignItems: "baseline",
				flexWrap: "wrap",
				columnGap: "0.85rem",
				minWidth: 0,
				// The model and the time go below a prompt, which gets the whole line.
				"&[data-prompt]": { display: "grid", gridTemplateColumns: "minmax(0,1fr)" },
			})}
			data-prompt={current?.job.promptLine ? "" : undefined}
		>
			<h2
				title={current?.job.promptLine}
				class={css({
					font: "500 clamp(1.6rem,2.25vw,2.15rem)/1.2 {fonts.display}",
					letterSpacing: "-0.025em",
					overflow: "hidden",
					whiteSpace: "nowrap",
					textOverflow: "ellipsis",
				})}
			>
				{current
					? nameOf(current.job)
					: example
						? output === "image"
							? "Temple at dawn"
							: "After dusk"
						: "Preview"}
			</h2>
			{#if current}
				<span class={muted}
					>{current.job.promptLine ? `${current.job.title}, ` : ""}{timeText(
						current.job.createdAt,
					)}</span
				>
			{:else if example}
				<span class={muted}>{output === "image" ? "Example image" : "Example still"}</span>
			{/if}
		</div>
		{#if current}
			<div
				class={[
					tools,
					css({
						"@media (max-width: 600px)": { flex: "1 0 100%", flexWrap: "wrap", gap: "0.25rem" },
					}),
				]}
			>
				{#if other}
					<button type="button" aria-pressed={!!pinned} onclick={compare} class={toolAction}>
						<Icon name="compare" /> Compare
					</button>
				{/if}
				{#if pinned}
					<button
						type="button"
						class={iconAction}
						aria-label="Swap images"
						title="Swap images"
						onclick={() => pinned && pick(pinned)}
					>
						<Icon name="swap" />
					</button>
					<button
						type="button"
						class={iconAction}
						aria-label={splitLabel}
						title={side ? "Use slider" : splitLabel}
						aria-pressed={side}
						onclick={() => (side = !side)}
					>
						<Icon name={side ? "compare" : portrait.current ? "stack" : "side"} />
					</button>
				{:else}
					<button
						type="button"
						class={toolAction}
						title="Fill the draft with this job’s settings"
						disabled={busy}
						onclick={() => act("fill")}
					>
						<Icon name="again" /> Run again
					</button>
					<UseMenu
						item={current.item}
						onhold={() => (selected = current?.item.id)}
						onproblem={(text) => (issue = text)}
					/>
					<button
						type="button"
						class={iconAction}
						aria-label="Download"
						title="Download"
						disabled={busy}
						onclick={() => act("download")}
					>
						<Icon name="download" />
					</button>
				{/if}
				{#if image}
					<button
						type="button"
						class={iconAction}
						aria-label="Full-size preview"
						title="Full-size preview"
						onclick={() => {
							selected = current?.item.id;
							view?.expand();
						}}
					>
						<Icon name="expand" />
					</button>
				{/if}
			</div>
		{/if}
	</header>

	{#if current}
		<ResultView item={current.item} {pinned} {layout} bind:this={view} />
	{:else if example}
		<div class={css({ display: "grid", placeItems: "center", containerType: "size" })}>
			<img
				class={css({ width: "min(100cqw,160cqh)", borderRadius: "6px" })}
				src={output === "image" ? dawn : dusk}
				alt={output === "image" ? "Temple at dawn" : "After dusk"}
			>
		</div>
	{:else}
		<div
			class={css({
				display: "grid",
				placeItems: "center",
				alignContent: "center",
				gap: "0.75rem",
				background: "surface",
				borderRadius: "7px",
				color: "muted",
				fontSize: "1.25rem",
				"& > svg": { width: "2rem", height: "2rem" },
				"& > p": { fontSize: "1rem" },
			})}
		>
			{#if moving}
				<ProgressRing item={moving} />
				<p>Waiting for results…</p>
			{:else}
				<Icon name={output} />
				{#if jobs}
					<p>No files in recent jobs.</p>
				{:else if !failed}
					<p>Loading recent jobs…</p>
				{/if}
			{/if}
		</div>
	{/if}

	<section
		bind:this={list}
		tabindex="-1"
		aria-labelledby={id}
		class={css({ minWidth: 0, _focusVisible: { outlineOffset: "4px" } })}
	>
		{#if issue}
			<p role="alert" class={muted}>{issue}</p>
		{/if}
		{#if failed}
			<p role="alert" class={muted}>
				Recent jobs could not be read.
				<button type="button" class={textAction} onclick={onretry}>Try again</button>
			</p>
		{/if}
		<div class={line}>
			<div class={line}>
				<h3 {id} class={css({ margin: 0, fontSize: "1rem", fontWeight: 550 })}>Recent jobs</h3>
				<a class={[textAction, css({ marginInlineStart: "0.4rem" })]} href="/jobs">All jobs</a>
			</div>
			{#if results.length > 1}
				<div class={tools}>
					<button
						type="button"
						class={iconAction}
						aria-label="Previous result"
						disabled={index <= 0}
						onclick={() => step(-1)}
					>
						<Icon name="back" />
					</button>
					<span aria-live="polite">{index + 1} / {results.length}</span>
					<button
						type="button"
						class={iconAction}
						aria-label="Next result"
						disabled={index === results.length - 1}
						onclick={() => step(1)}
					>
						<Icon name="forward" />
					</button>
				</div>
			{/if}
		</div>
		{#if ordered?.length}
			<ul
				bind:this={strip}
				class={css({
					display: "grid",
					gridAutoFlow: "column",
					gridAutoColumns: "clamp(6.75rem,calc((100% - 4.375rem) / 6),11rem)",
					gap: "0.875rem",
					margin: "0 -5px",
					padding: "5px",
					listStyle: "none",
					overflowX: "auto",
					scrollbarWidth: "thin",
					scrollPadding: "5px",
				})}
			>
				{#each ordered as job (job.job)}
					{#each job.files.length ? job.files : [undefined] as file (file?.id)}
						<li>
							<RecentTile
								{job}
								{file}
								selected={!!file && file.id === current?.item.id}
								pinned={!!file && file.id === pinned?.id}
								isNew={worked.has(job.job)}
								onpick={pick}
							/>
						</li>
					{/each}
				{/each}
			</ul>
		{:else if example}
			<p class={muted}>No recent {output} jobs.</p>
		{/if}
	</section>
</section>
