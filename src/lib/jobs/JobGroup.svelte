<script lang="ts">
import Icon from "#lib/components/Icon.svelte";
import type { JobSummary } from "#lib/core/contract.ts";
import Thumbnail from "#lib/media/Thumbnail.svelte";
import { note, panel, panelHeading, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import JobActions from "./JobActions.svelte";
import JobState from "./JobState.svelte";
import { costText, nameOf, timeText } from "./words.ts";

let {
	jobs,
	onchange,
}: {
	/** Jobs of one press of Send. */
	jobs: [JobSummary, ...JobSummary[]];
	onchange: () => unknown;
} = $props();
const id = $props.id();
const [first] = $derived(jobs);
// They were sent with one prompt. A single file of it may be damaged.
const promptLine = $derived(jobs.find((job) => job.promptLine)?.promptLine);
const shownFiles = 4;
const pageOf = ({ job }: JobSummary) => `/jobs/${encodeURIComponent(job)}`;
</script>

<section class={panel} aria-labelledby={id}>
	<header
		class={css({
			display: "flex",
			flexWrap: "wrap",
			alignItems: "baseline",
			gap: "0 0.75rem",
			padding: "1.25rem 1.25rem 0.9rem",
		})}
	>
		<h2
			{id}
			class={[
				panelHeading,
				css({
					overflowWrap: "anywhere",
					"&[data-prompt]": { flexBasis: "100%", lineClamp: 2, marginBlockEnd: "0.3rem" },
				}),
			]}
			data-prompt={promptLine ? "" : undefined}
		>
			{promptLine ?? first.title}
		</h2>
		{#if promptLine}
			<span class={note}>{first.title}</span>
		{/if}
		<span class={note}>{first.provider}</span>
		{#if first.batch.jobs > 1}
			<span class={note}>{first.batch.jobs} jobs</span>
		{/if}
		<time
			class={[note, css({ marginInlineStart: "auto" })]}
			datetime={new Date(first.createdAt).toISOString()}
			>{timeText(first.createdAt)}</time
		>
	</header>
	<ul class={css({ margin: 0, padding: 0, listStyle: "none" })}>
		{#each jobs as job (job.job)}
			{const several = $derived(job.batch.jobs > 1)}
			<li
				class={css({
					position: "relative",
					display: "grid",
					gridTemplateColumns: "5.5rem minmax(0, 1fr)",
					alignItems: "start",
					gap: "0.75rem 1rem",
					padding: "0.9rem 1.15rem",
					borderBlockStart: "1px solid {colors.line}",
					"&:has(a:hover)": { background: "field" },
					_last: { borderBottomRadius: "12px" },
				})}
			>
				<div
					class={css({
						position: "relative",
						display: "grid",
						placeItems: "center",
						width: "5.5rem",
						height: "5.5rem",
						overflow: "hidden",
						borderRadius: "8px",
						background: "canvas",
						color: "muted",
					})}
				>
					{#if job.files.length}
						{const files = $derived(job.files.slice(0, shownFiles))}
						<span
							class={css({
								display: "grid",
								gridTemplateColumns: "1fr",
								gap: "2px",
								width: "100%",
								height: "100%",
								"&[data-several]": { gridTemplateColumns: "1fr 1fr", gridAutoRows: "1fr" },
								"& > *": { minHeight: 0 },
							})}
							data-several={files.length > 1 || undefined}
						>
							{#each files as file (file.id)}
								<Thumbnail item={file} />
							{/each}
						</span>
						{#if job.files.length > shownFiles}
							<span
								class={css({
									position: "absolute",
									insetBlockEnd: "0.3rem",
									insetInlineEnd: "0.3rem",
									paddingInline: "0.35rem",
									borderRadius: "5px",
									background: "overlay",
									color: "overlayInk",
									fontSize: "0.75rem",
									fontWeight: 600,
								})}
							>
								+{job.files.length - shownFiles}
							</span>
						{/if}
					{:else}
						<Icon name={job.output} />
					{/if}
				</div>
				<div class={css({ display: "grid", gap: "0.35rem", minWidth: 0 })}>
					<JobState {job} />
					<p class={[note, css({ textWrap: "pretty" })]}>{costText(job)}</p>
					<div
						class={css({ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0 1rem" })}
					>
						<a
							class={[
								textAction,
								// The picture opens the job too.
								css({
									_after: {
										content: '""',
										position: "absolute",
										insetBlockStart: "0.9rem",
										insetInlineStart: "1.15rem",
										width: "5.5rem",
										height: "5.5rem",
									},
								}),
							]}
							href={pageOf(job)}
							aria-label={several
								? `Open job ${job.batch.position} of ${job.batch.jobs}, ${nameOf(job)}`
								: `Open job, ${nameOf(job)}`}
						>
							{several ? `Open job ${job.batch.position}` : "Open job"}
						</a>
						<JobActions {job} ondone={onchange} />
					</div>
				</div>
			</li>
		{/each}
	</ul>
</section>
