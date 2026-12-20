<script lang="ts">
import { onMount } from "svelte";
import type { Activity, ActivityItem, RecentActivity } from "#lib/shared/activity/activity.ts";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import {
	activityAnnouncements,
	activityFigure,
	activitySegments,
	activityStatus,
	attemptLabel,
	phaseLabel,
} from "#lib/shared/activity/presentation.ts";
import { queueIntent } from "#lib/shared/activity/queue-intent.ts";
import { jobSuffix, shortJobId } from "#lib/shared/jobs/short-id.ts";
import { providerNames } from "#lib/shared/providers/connections.ts";
import { cx } from "#styled-system/css";
import ActivityProgress from "./ActivityProgress.svelte";
import * as strip from "./activity-strip-styles.ts";
import * as shell from "./studio-shell-styles.ts";

let { hash, pathname }: { hash: string; pathname: string } = $props();
const bodyId = $props.id();
let activity = $state.raw<Activity>();
let open = $state(false);
let announcement = $state({ id: 0, text: "" });
const first = $derived(activity?.items[0]);
const recent = $derived.by(() => {
	const entries: RecentActivity[] = [];
	const counts = { failed: 0, uncertain: 0, stopped: 0 };
	const batches = new Set(activity?.items.flatMap((item) => ("batch" in item ? [item.batch] : [])));
	for (const ending of activity?.recent ?? []) {
		if (ending.phase === "saved" || ending.phase === "completed") continue;
		if (ending.phase !== "stopped" && ending.batch) {
			if (batches.has(ending.batch)) continue;
			batches.add(ending.batch);
		}
		entries.push(ending);
		counts[ending.phase]++;
	}
	return { entries, ...counts };
});
const attention = $derived(recent.entries[0]);
const total = $derived(
	(activity ? activity.items.length + activity.overflow : 0) + Number(!!$queueIntent),
);
const count = $derived(
	(total ? `${total} active` : activity ? "Nothing in progress" : "Checking…") +
		(recent.failed ? ` · ${recent.failed} failed` : "") +
		(recent.uncertain ? ` · ${recent.uncertain} uncertain` : "") +
		(recent.stopped ? ` · ${recent.stopped} stopped` : ""),
);
const identity = (item: ActivityItem) =>
	"dispatch" in item ? item.dispatch : "batch" in item ? item.batch : item.job;
const title = (item: ActivityItem) =>
	"dispatch" in item ? `${item.name} dispatch` : "batch" in item ? `${item.name} batch` : item.name;

// Without a composer, the single-job batch uses its time-ordered job ID.
const activitySuffix = (item: ActivityItem | RecentActivity) =>
	"dispatch" in item ? undefined : jobSuffix("batch" in item && item.batch ? item.batch : item.job);

// Keep the short ID visible when the collapsed line clips a long name or status.
function lead(item: ActivityItem | RecentActivity, text: string) {
	const suffix = activitySuffix(item);
	return suffix ? `${suffix} · ${text}` : text;
}

// Seedream dispatches and attempts redirect to their page in Jobs history.
function jobLink(id: string, href?: string) {
	const encoded = encodeURIComponent(id);
	const target = href ?? `/jobs/${encoded}`;
	return {
		href: target,
		current: pathname === target || (!href && pathname === "/jobs" && hash === `#job-${encoded}`),
	};
}

onMount(() => {
	const announce = activityAnnouncements(Date.now());
	return activityPoller().subscribe((next) => {
		activity = next;
		const text = announce(next);
		if (text) announcement = { id: announcement.id + 1, text };
	});
});
</script>

{#snippet summary()}
	<span class={strip.title}>Activity</span><span class={strip.muted}>{count}</span>
{/snippet}

<section class={strip.root} aria-label="Activity">
	<button
		type="button"
		class={strip.toggle}
		aria-expanded={open}
		aria-controls={bodyId}
		onclick={() => (open = !open)}
	>
		{@render summary()}
		<svg class={cx(shell.icon, strip.icon)} viewBox="0 0 24 24" aria-hidden="true">
			<path d="m6 9 6 6 6-6" />
		</svg>
		{#if !open && ($queueIntent || attention || first)}
			<span class={strip.lead} data-phase={attention?.phase}>
				{$queueIntent
					? $queueIntent.status
					: attention
						? lead(attention, `${phaseLabel[attention.phase]} · ${attention.name}`)
						: first && lead(first, `${title(first)} · ${activityStatus(first)}`)}
			</span>
		{/if}
	</button>
	<div id={bodyId} class={cx(shell.frame, strip.body)} data-open={open ? "" : undefined}>
		<div class={strip.heading}>
			{@render summary()}
		</div>
		{#if $queueIntent || recent.entries.length || activity?.items.length}
			<!-- biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics with list-style: none. -->
			<ul class={strip.items} role="list" aria-label="Activity entries">
				{#if $queueIntent}
					<li>
						<div class={strip.item}>
							<span class={strip.name}>{$queueIntent.name}</span>
							<button type="button" class={strip.cancel} onclick={$queueIntent.cancel}>
								Cancel
							</button>
							<span class={strip.status}>{$queueIntent.status}</span>
						</div>
					</li>
				{/if}
				{#each recent.entries as ending (ending.job ?? ending.dispatch)}
					{@const link = jobLink(
						ending.job ?? ending.dispatch,
						ending.phase === "stopped" ? undefined : ending.href,
					)}
					<li>
						<a
							class={strip.item}
							data-recent
							href={link.href}
							aria-current={link.current ? "location" : undefined}
						>
							<span class={strip.attention} data-phase={ending.phase}
								>{phaseLabel[ending.phase]}</span
							>
							<span class={strip.name}>{ending.name}</span>
							{#if ending.phase !== "stopped" && ending.batch}
								<span class={strip.muted}
									>Batch {shortJobId(ending.batch)} · Job {ending.member}</span
								>
							{:else if ending.phase !== "stopped" && ending.dispatch !== undefined}
								<span class={strip.muted}>{attemptLabel(ending.position, ending.attempt)}</span>
							{:else if ending.phase !== "stopped" && jobSuffix(ending.job)}
								<span class={strip.muted}>{jobSuffix(ending.job)}</span>
							{/if}
						</a>
					</li>
				{/each}
				{#each activity?.items as item (identity(item))}
					{@const link = jobLink(identity(item), "batch" in item ? item.href : undefined)}
					{@const figure = activityFigure(item)}
					{@const suffix = activitySuffix(item)}
					<li>
						<a
							class={strip.item}
							href={link.href}
							aria-current={link.current ? "location" : undefined}
						>
							<span class={strip.name}
								>{title(item)}
								<span class={strip.provider}>· {providerNames[item.provider]}</span></span
							>
							{#if figure !== null && "progress" in item}
								<span aria-hidden="true">{figure}%</span>
							{/if}
							<div class={strip.stages}>
								{#each activitySegments(item) as segment}
									{#if segment.item}
										<ActivityProgress item={segment.item} label={segment.label ?? item.name} />
									{:else}
										<span
											class={strip.marker}
											data-done={segment.done ? "" : undefined}
											aria-hidden="true"
										></span>
									{/if}
								{/each}
							</div>
							<span class={strip.status}
								>{activityStatus(item)}{#if suffix}
									· {suffix}
								{/if}</span
							>
							{#if !suffix}
								<span class={shell.screenReaderText}>{identity(item).slice(0, 8)}</span>
							{/if}
						</a>
					</li>
				{/each}
			</ul>
		{/if}
		<a class={strip.all} href="/jobs"
			>{activity?.overflow ? `and ${activity.overflow} more` : "All jobs →"}</a
		>
	</div>
	<div
		class={shell.screenReaderText}
		role="log"
		aria-label="Activity updates"
		aria-live="polite"
		aria-relevant="additions"
	>
		{#if $queueIntent}
			<span>{$queueIntent.name} · {$queueIntent.status}</span>
		{/if}
		{#key announcement.id}
			{#if announcement.text}
				<span>{announcement.text}</span>
			{/if}
		{/key}
	</div>
</section>
