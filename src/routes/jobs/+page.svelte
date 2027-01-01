<script module lang="ts">
import type { JobSummary } from "#lib/core/contract.ts";
import { libraryView } from "#lib/jobs/library.svelte.ts";

const openJobs = libraryView<JobSummary>("jobs", ({ job }) => job);
</script>

<script lang="ts">
import { untrack } from "svelte";
import JobGroup from "#lib/jobs/JobGroup.svelte";
import LibraryTools from "#lib/jobs/LibraryTools.svelte";
import { followJobs } from "#lib/jobs/live.svelte.ts";
import OlderResults from "#lib/jobs/OlderResults.svelte";
import { css } from "#styled-system/css";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
const list = openJobs(untrack(() => data));
const live = followJobs(() => list.items, list.refresh);

/** Jobs of one press of Send, in the order they were asked for. */
const groups = $derived.by(() => {
	const groups = new Map<string, [JobSummary, ...JobSummary[]]>();
	for (const job of list.items.map(live)) {
		const group = groups.get(job.batch.id);
		if (group) group.push(job);
		else groups.set(job.batch.id, [job]);
	}
	for (const group of groups.values()) group.sort((a, b) => a.batch.position - b.batch.position);
	return [...groups];
});
</script>

<svelte:head><title>Jobs · Siluet</title></svelte:head>
<LibraryTools {list} providers={data.providers} />
{#if groups.length}
	<div class={css({ display: "grid", gap: "1rem", marginBlockStart: "1.5rem" })}>
		{#each groups as [batch, jobs] (batch)}
			<div data-library-item>
				<JobGroup {jobs} onchange={list.refresh} />
			</div>
		{/each}
	</div>
{:else if !list.count && !list.busy && !list.problem}
	<p class={css({ marginBlockStart: "0.75rem", color: "muted", maxWidth: "60ch" })}>
		Every job you send appears here with its state, cost and files. Start one in
		<a class={css({ color: "accent" })} href="/image">Image Studio</a>
		or
		<a class={css({ color: "accent" })} href="/video">Video Studio</a>.
	</p>
{/if}
<OlderResults {list} />
