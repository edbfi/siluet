<script lang="ts">
import { isMoving, stateTone, statusText } from "#lib/activity/activity.ts";
import ProgressBar from "#lib/activity/ProgressBar.svelte";
import Icon from "#lib/components/Icon.svelte";
import Thumbnail from "#lib/media/Thumbnail.svelte";
import { panelHeading, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import type { JobSummary } from "./types.ts";

let {
	jobs,
	failed,
	onretry,
}: {
	/** Absent until they have been read. */
	jobs?: JobSummary[];
	failed: boolean;
	onretry: () => void;
} = $props();
const id = $props.id();

const row = css({
	display: "flex",
	gap: "0.75rem",
	margin: 0,
	padding: "0 0 0.5rem",
	listStyle: "none",
	overflowX: "auto",
	scrollbarWidth: "thin",
	"& > li": { flex: "none", width: "9rem" },
});
const picture = css({
	position: "relative",
	display: "grid",
	placeItems: "center",
	height: "9rem",
	overflow: "hidden",
	border: "1px solid {colors.line}",
	borderRadius: "10px",
	background: "surface",
	color: "muted",
	// A file can replace the icon during a press, and a click needs what was pressed to stay.
	pointerEvents: "none",
});
</script>

<section class={css({ marginBlockStart: "2rem" })} aria-labelledby={id}>
	<div class={css({ display: "flex", alignItems: "center", justifyContent: "space-between" })}>
		<h2 {id} class={panelHeading}>Recent jobs</h2>
		<a class={textAction} href="/jobs">All jobs</a>
	</div>
	{#if jobs?.length}
		<ul class={row}>
			{#each jobs as job (job.job)}
				<li>
					<a
						class={css({
							display: "grid",
							gap: "0.35rem",
							color: "ink",
							fontSize: "0.8rem",
							textDecoration: "none",
							_focusVisible: { outlineOffset: "-3px" },
						})}
						href={`/jobs/${encodeURIComponent(job.job)}`}
					>
						<span class={picture}>
							{#if job.files[0]}
								<Thumbnail item={job.files[0]} />
							{:else}
								<Icon name={job.output} />
							{/if}
							{#if job.files.length > 1}
								<span
									class={css({
										position: "absolute",
										insetBlockStart: "0.35rem",
										insetInlineEnd: "0.35rem",
										paddingInline: "0.4rem",
										borderRadius: "5px",
										background: "rail",
										color: "railInk",
										fontWeight: 600,
									})}
								>
									{job.files.length}<span class={css({ srOnly: true })}>&nbsp;files</span>
								</span>
							{/if}
						</span>
						{#if isMoving(job)}
							<ProgressBar item={job} />
						{/if}
						<span
							class={css({
								fontWeight: 650,
								fontVariantNumeric: "tabular-nums",
								"&[data-tone=danger]": { color: "danger" },
								"&[data-tone=warning]": { color: "warning" },
							})}
							data-tone={stateTone(job)}
							>{statusText(job)}</span
						>
						<span
							class={css({
								overflow: "hidden",
								color: "muted",
								textOverflow: "ellipsis",
								whiteSpace: "nowrap",
							})}
							>{job.title}</span
						>
					</a>
				</li>
			{/each}
		</ul>
	{:else if failed}
		<p class={css({ color: "muted" })} role="alert">
			Recent jobs could not be read.
			<button type="button" class={textAction} onclick={onretry}>Try again</button>
		</p>
	{:else if jobs}
		<p class={css({ color: "muted" })}>Results appear here as soon as they are saved.</p>
	{:else}
		<ul class={row} aria-hidden="true">
			{#each [1, 2, 3, 4] as place (place)}
				<li><span class={[picture, css({ opacity: 0.6 })]}></span></li>
			{/each}
		</ul>
	{/if}
</section>
