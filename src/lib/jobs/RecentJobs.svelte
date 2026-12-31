<script lang="ts">
import { onDestroy } from "svelte";
import { prefersReducedMotion } from "svelte/motion";
import { MediaQuery } from "svelte/reactivity";
import { isMoving, stateTone, statusText } from "#lib/activity/activity.ts";
import ProgressBar from "#lib/activity/ProgressBar.svelte";
import dusk from "#lib/assets/after-dusk.webp";
import dawn from "#lib/assets/temple-at-dawn.webp";
import Icon from "#lib/components/Icon.svelte";
import type { Filling, JobSummary } from "#lib/core/contract.ts";
import { type MediaItem, shownAs } from "#lib/core/media.ts";
import type { OutputKind } from "#lib/core/model.ts";
import { downloadFile } from "#lib/media/download.ts";
import Thumbnail from "#lib/media/Thumbnail.svelte";
import { iconAction, textAction, toolAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { invalidate, preloadData } from "$app/navigation";
import { counterpart } from "./compare.ts";
import { jobsKey } from "./keys.ts";
import ResultView from "./ResultView.svelte";
import UseMenu from "./UseMenu.svelte";
import { fileLabel, nameOf, timeText } from "./words.ts";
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
		if (action === "download") return await downloadFile(item.id);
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
const picture = css({
	position: "relative",
	display: "grid",
	placeItems: "center",
	width: "100%",
	aspectRatio: "1.65",
	maxHeight: "clamp(3.75rem,10svh,6.75rem)",
	padding: 0,
	border: 0,
	borderRadius: "7px",
	background: "surface",
	color: "muted",
	"&[aria-pressed=true]": { outline: "2px solid {colors.accent}", outlineOffset: "3px" },
	"&[data-pinned=true]": { outline: "2px dashed {colors.muted}", outlineOffset: "3px" },
	"&:hover, &:focus-visible": { outline: "2px solid {colors.ink}", outlineOffset: "3px" },
});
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
				"& svg": { width: "2rem", height: "2rem" },
			})}
		>
			<Icon name={output} />
			{#if jobs?.some(isMoving)}
				<p>Waiting for results…</p>
			{:else if jobs}
				<p>No files in recent jobs.</p>
			{:else if !failed}
				<p>Loading recent jobs…</p>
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
							{#if file}
								<button
									type="button"
									class={[
										picture,
										css({
											"& > span": { borderRadius: "inherit", position: "absolute", inset: 0 },
										}),
									]}
									aria-pressed={file.id === current?.item.id}
									data-pinned={file.id === pinned?.id}
									aria-label={`Show ${fileLabel(job, file)}`}
									title={job.promptLine}
									onclick={() => pick(file)}
								>
									<Thumbnail item={file} />
								</button>
							{/if}
							<a
								class={css({
									display: "grid",
									gap: "0.4rem",
									fontSize: "0.8rem",
									color: "muted",
									textDecoration: "none",
									fontVariantNumeric: "tabular-nums",
									"&[data-tone=danger]": { color: "danger" },
									"&[data-tone=warning]": { color: "warning" },
									_hover: { color: "accent", textDecoration: "underline" },
								})}
								href={jobPath(job)}
								title={`Open job, ${nameOf(job)}`}
								aria-label={`${statusText(job)}, open job for ${file ? fileLabel(job, file) : nameOf(job)}`}
								data-tone={stateTone(job)}
							>
								{#if !file}
									<span
										class={[
											picture,
											css({
												alignContent: "center",
												gap: "0.3rem",
												gridTemplateColumns: "minmax(0,1fr)",
											}),
										]}
									>
										{#if !job.promptLine}
											<Icon name={job.output} />
										{/if}
										<span
											class={css({
												maxWidth: "90%",
												whiteSpace: "nowrap",
												overflow: "hidden",
												textOverflow: "ellipsis",
												"&[data-prompt]": {
													color: "ink",
													font: "450 0.95rem / 1.25 {fonts.display}",
													textAlign: "center",
													whiteSpace: "normal",
													overflowWrap: "anywhere",
													lineClamp: 3,
												},
											})}
											data-prompt={job.promptLine ? "" : undefined}
											>{nameOf(job)}</span
										>
									</span>
								{/if}
								{#if isMoving(job)}
									<ProgressBar item={job} />
								{/if}
								<span
									class={css({
										marginTop: "0.35rem",
										minHeight: "1.65rem",
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										"& svg": { width: "1rem", height: "1rem" },
									})}
								>
									{statusText(job)}<Icon name="forward" />
								</span>
							</a>
						</li>
					{/each}
				{/each}
			</ul>
		{:else if example}
			<p class={muted}>No recent {output} jobs.</p>
		{/if}
	</section>
</section>
