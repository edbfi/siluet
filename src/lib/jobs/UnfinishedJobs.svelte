<script lang="ts">
import { isMoving, stateTone, statusText } from "#lib/activity/activity.ts";
import ProgressBar from "#lib/activity/ProgressBar.svelte";
import type { OpenJob } from "#lib/core/contract.ts";
import { note, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { jobLabel, nameOf, sentText, stateHelp } from "./words.ts";

let {
	jobs,
	more,
}: {
	jobs: OpenJob[];
	/** How many are not among them. */
	more: number;
} = $props();
const id = $props.id();
</script>

<section aria-labelledby={id} class={css({ marginBlockStart: "2rem" })}>
	<h2 {id} class={css({ font: "550 1rem / 1.4 {fonts.body}", letterSpacing: "normal" })}>
		Unfinished jobs
	</h2>
	<ul class={css({ margin: 0, marginBlockStart: "0.5rem", padding: 0, listStyle: "none" })}>
		{#each jobs as job (job.job)}
			{const reason = $derived([job.message, stateHelp(job)].filter(Boolean).join(" "))}
			<li
				class={css({
					position: "relative",
					display: "grid",
					gap: "0.3rem",
					paddingBlock: "0.85rem",
					borderBlockStart: "1px solid {colors.line}",
				})}
			>
				<a
					class={css({
						color: "ink",
						font: "450 1.15rem / 1.3 {fonts.display}",
						textDecoration: "none",
						overflowWrap: "anywhere",
						lineClamp: 2,
						_hover: { color: "accent", textDecoration: "underline" },
						// The whole row opens the job.
						_after: { content: '""', position: "absolute", inset: 0 },
					})}
					href={`/jobs/${encodeURIComponent(job.job)}`}
					title={job.promptLine}
					aria-label={jobLabel(job)}
				>
					{nameOf(job)}
				</a>
				<div
					class={css({
						display: "flex",
						flexWrap: "wrap",
						alignItems: "baseline",
						justifyContent: "space-between",
						gap: "0 1rem",
					})}
				>
					<p
						class={css({
							fontSize: "0.875rem",
							fontWeight: 650,
							fontVariantNumeric: "tabular-nums",
							"&[data-tone=danger]": { color: "danger" },
							"&[data-tone=warning]": { color: "warning" },
						})}
						data-tone={stateTone(job)}
					>
						{statusText(job)}
					</p>
					<p class={note}>{job.promptLine ? job.title : job.provider}, {sentText(job)}</p>
				</div>
				{#if isMoving(job)}
					<ProgressBar item={job} />
				{/if}
				{#if reason}
					<!-- What the owner has to do is told in full. -->
					<p
						class={css({
							fontSize: "0.875rem",
							overflowWrap: "anywhere",
							"&[data-brief]": { lineClamp: 2 },
						})}
						data-brief={!stateTone(job) || undefined}
					>
						{reason}
					</p>
				{/if}
			</li>
		{/each}
	</ul>
	{#if more}
		<a class={textAction} href="/jobs">and {more} more</a>
	{/if}
</section>
