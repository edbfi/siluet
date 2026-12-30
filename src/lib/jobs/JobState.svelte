<script lang="ts">
import { isMoving, stateTone, statusText } from "#lib/activity/activity.ts";
import ProgressBar from "#lib/activity/ProgressBar.svelte";
import type { JobSummary } from "#lib/core/contract.ts";
import { note } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { sizeText, stateHelp, timeText } from "./words.ts";

/** How a job is doing, in words. */
let { job }: { job: JobSummary } = $props();
const help = $derived(stateHelp(job));
const plain = css({ fontSize: "0.875rem", maxWidth: "70ch", overflowWrap: "anywhere" });
</script>

<p
	class={css({
		fontWeight: 650,
		fontVariantNumeric: "tabular-nums",
		"&[data-tone=success]": { color: "success" },
		"&[data-tone=danger]": { color: "danger" },
		"&[data-tone=warning]": { color: "warning" },
	})}
	data-tone={job.state === "done" ? "success" : stateTone(job)}
>
	{statusText(job)}
</p>
{#if isMoving(job)}
	<ProgressBar item={job} />
{/if}
{#if job.state === "uploading" && job.upload}
	<p class={note}>{sizeText(job.upload.sent)} of {sizeText(job.upload.total)}</p>
{/if}
{#if job.message}
	<p class={plain}>{job.message}</p>
{/if}
{#if help}
	<p class={plain}>{help}</p>
{/if}
{#if job.saveBy}
	<p class={plain}>
		{job.provider} keeps files that are not saved yet until
		<time datetime={new Date(job.saveBy).toISOString()}>{timeText(job.saveBy)}</time>.
	</p>
{/if}
