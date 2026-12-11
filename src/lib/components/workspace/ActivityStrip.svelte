<script lang="ts">
import { onMount } from "svelte";
import type { Activity, ActivityItem, RecentActivity } from "#lib/shared/activity/activity.ts";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import {
	activityAnnouncements,
	activityFigure,
	activityStatus,
	attemptLabel,
	phaseLabel,
} from "#lib/shared/activity/presentation.ts";
import { seedreamProviderNames } from "#lib/shared/image-studio/seedream-options.ts";
import { cx } from "#styled-system/css";
import { goto } from "$app/navigation";
import ActivityProgress from "./ActivityProgress.svelte";
import { strip } from "./activity-strip-styles.ts";
import { shell } from "./studio-shell-styles.ts";

let { hash }: { hash: string } = $props();
const bodyId = $props.id();
let activity = $state.raw<Activity>();
let open = $state(false);
let announcement = $state({ id: 0, text: "" });
const first = $derived(activity?.items[0]);
const recent = $derived.by(() => {
	const entries: RecentActivity[] = [];
	const counts = { failed: 0, uncertain: 0, stopped: 0 };
	for (const ending of activity?.recent ?? []) {
		if (ending.phase === "saved" || ending.phase === "completed") continue;
		entries.push(ending);
		counts[ending.phase]++;
	}
	return { entries, ...counts };
});
const attention = $derived(recent.entries[0]);
const total = $derived(activity ? activity.items.length + activity.overflow : 0);
const count = $derived(
	(total ? `${total} active` : activity ? "Nothing in progress" : "Checking…") +
		(recent.failed ? ` · ${recent.failed} failed` : "") +
		(recent.uncertain ? ` · ${recent.uncertain} uncertain` : "") +
		(recent.stopped ? ` · ${recent.stopped} stopped` : ""),
);
const identity = (item: ActivityItem) => ("dispatch" in item ? item.dispatch : item.job);
const title = (item: ActivityItem) => ("dispatch" in item ? `${item.name} dispatch` : item.name);

// A same-page link can be activated before the poll's history reload renders its anchor.
function openJob(event: MouseEvent & { currentTarget: HTMLAnchorElement }) {
	if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
	const link = event.currentTarget;
	if (location.pathname !== "/jobs" || document.getElementById(link.hash.slice(1))) return;
	event.preventDefault();
	void goto(link.href, { invalidate: ["studio:jobs"] });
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
		{#if !open && (attention || first)}
			<span class={strip.lead} data-phase={attention?.phase}>
				{attention
					? `${phaseLabel[attention.phase]} · ${attention.name}`
					: first && `${title(first)} · ${activityStatus(first)}`}
			</span>
		{/if}
	</button>
	<div id={bodyId} class={cx(shell.frame, strip.body)} data-open={open ? "" : undefined}>
		<div class={strip.heading}>
			{@render summary()}
		</div>
		{#if recent.entries.length || activity?.items.length}
			<!-- biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics with list-style: none. -->
			<ul class={strip.items} role="list" aria-label="Activity entries">
				{#each recent.entries as ending (ending.job ?? ending.dispatch)}
					{@const fragment = `#job-${encodeURIComponent(ending.job ?? ending.dispatch)}`}
					<li>
						<a
							class={strip.item}
							data-recent
							href={`/jobs${fragment}`}
							onclick={openJob}
							aria-current={hash === fragment ? "location" : undefined}
						>
							<span class={strip.attention} data-phase={ending.phase}
								>{phaseLabel[ending.phase]}</span
							>
							<span class={strip.name}>{ending.name}</span>
							{#if ending.phase !== "stopped" && ending.dispatch !== undefined}
								<span class={strip.muted}>{attemptLabel(ending.position, ending.attempt)}</span>
							{/if}
						</a>
					</li>
				{/each}
				{#each activity?.items as item (identity(item))}
					{@const fragment = `#job-${encodeURIComponent(identity(item))}`}
					{@const figure = activityFigure(item)}
					{@const confirming = "confirming" in item && item.confirming}
					<li>
						<a
							class={strip.item}
							href={`/jobs${fragment}`}
							onclick={openJob}
							aria-current={hash === fragment ? "location" : undefined}
						>
							<span class={strip.name}
								>{title(item)}
								<span class={strip.provider}>· {seedreamProviderNames[item.provider]}</span></span
							>
							{#if figure !== null && "progress" in item}
								<span aria-hidden="true">{figure}%</span>
							{/if}
							<div class={strip.stages}>
								{#if "dispatch" in item}
									{#each item.members as member (member.job)}
										<span class={strip.marker} aria-hidden="true"></span>
									{/each}
								{:else}
									{@const hasUpload = "files" in item || item.hasUploads}
									{@const stage =
										item.phase === "saving"
											? 2
											: item.phase === "queued" || item.phase === "uploading"
												? 0
												: 1}
									{#each hasUpload ? [0, 1, 2] : [1, 2] as segment}
										{#if segment === stage && (figure !== null || confirming)}
											<ActivityProgress {item} label={`${item.name} ${activityStatus(item)}`} />
										{:else}
											<span
												class={strip.marker}
												data-done={segment < stage ? "" : undefined}
												aria-hidden="true"
											></span>
										{/if}
									{/each}
								{/if}
							</div>
							<span class={strip.status}>{activityStatus(item)}</span>
							<span class={shell.screenReaderText}>{identity(item).slice(0, 8)}</span>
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
		{#key announcement.id}
			{#if announcement.text}
				<span>{announcement.text}</span>
			{/if}
		{/key}
	</div>
</section>
