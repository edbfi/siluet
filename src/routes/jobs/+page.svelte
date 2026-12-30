<script lang="ts">
import type { JobSummary } from "#lib/core/contract.ts";
import JobGroup from "#lib/jobs/JobGroup.svelte";
import { jobsKey } from "#lib/jobs/keys.ts";
import { followJobs } from "#lib/jobs/live.svelte.ts";
import { textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { invalidate } from "$app/navigation";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
const refresh = () => invalidate(jobsKey, true);
const live = followJobs(() => data.items, refresh);

/** Jobs of one press of Send, in the order they were asked for. */
const groups = $derived.by(() => {
	const groups = new Map<string, [JobSummary, ...JobSummary[]]>();
	for (const job of data.items.map(live)) {
		const group = groups.get(job.batch.id);
		if (group) group.push(job);
		else groups.set(job.batch.id, [job]);
	}
	for (const group of groups.values()) group.sort((a, b) => a.batch.position - b.batch.position);
	return [...groups];
});
</script>

<svelte:head><title>Jobs · Siluet</title></svelte:head>
<h1>Jobs</h1>
{#if groups.length}
	<div class={css({ display: "grid", gap: "1rem", marginBlockStart: "1.5rem" })}>
		{#each groups as [batch, jobs] (batch)}
			<JobGroup {jobs} onchange={refresh} />
		{/each}
	</div>
{:else}
	<p class={css({ marginBlockStart: "0.75rem", color: "muted", maxWidth: "60ch" })}>
		{#if data.after}
			There are no older jobs.
		{:else}
			Every job you send appears here with its state, cost and files. Start one in
			<a class={css({ color: "accent" })} href="/image">Image Studio</a>
			or
			<a class={css({ color: "accent" })} href="/video">Video Studio</a>.
		{/if}
	</p>
{/if}
{#if data.after || data.next}
	<nav
		class={css({ display: "flex", justifyContent: "space-between", marginBlockStart: "1rem" })}
		aria-label="Pages of jobs"
	>
		{#if data.after}
			<a class={textAction} href="/jobs">Newest jobs</a>
		{/if}
		{#if data.next}
			<a
				class={[textAction, css({ marginInlineStart: "auto" })]}
				href={`/jobs?after=${encodeURIComponent(data.next)}`}
				>Older jobs</a
			>
		{/if}
	</nav>
{/if}
