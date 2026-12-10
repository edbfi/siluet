<script lang="ts">
import { onMount } from "svelte";
import type { Activity, ActivityItem, RecentActivity } from "#lib/shared/activity/activity.ts";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import {
	activityAnnouncements,
	activityFigure,
	activityStatus,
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
	let latest: RecentActivity | undefined;
	let failed = 0;
	let uncertain = 0;
	for (const ending of activity?.recent ?? []) {
		if (ending.dispatch !== undefined) continue;
		if (ending.phase === "failed") failed++;
		else if (ending.phase === "uncertain") uncertain++;
		else continue;
		latest ??= ending;
	}
	return { latest, failed, uncertain };
});
const attention = $derived(recent.latest);
const total = $derived(activity ? activity.items.length + activity.overflow : 0);
const count = $derived(
	(total ? `${total} active` : activity ? "Nothing in progress" : "Checking…") +
		(recent.failed ? ` · ${recent.failed} failed` : "") +
		(recent.uncertain ? ` · ${recent.uncertain} uncertain` : ""),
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
		{#if attention}
			{@const fragment = `#job-${encodeURIComponent(attention.job)}`}
			<a
				class={strip.item}
				data-recent
				href={`/jobs${fragment}`}
				onclick={openJob}
				aria-current={hash === fragment ? "location" : undefined}
			>
				<span class={strip.attention} data-phase={attention.phase}
					>{phaseLabel[attention.phase]}</span
				>
				<span class={strip.name}>{attention.name}</span>
			</a>
		{/if}
		{#if activity?.items.length}
			<!-- biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics with list-style: none. -->
			<ul class={strip.items} role="list" aria-label="Active work">
				{#each activity.items as item (identity(item))}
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
							<svg class={cx(shell.icon, strip.icon)} viewBox="0 0 24 24" aria-hidden="true">
								{#if "dispatch" in item}
									<path d="M4 16V6a2 2 0 0 1 2-2h10" />
									<rect x="7" y="7" width="13" height="13" rx="2" />
								{:else if item.kind === "video"}
									<rect x="2" y="5" width="14" height="14" rx="2" />
									<path d="m16 9 6-3v12l-6-3z" />
								{:else}
									<rect x="3" y="4" width="18" height="16" rx="2" />
									<path d="m4 17 5-4 3 2 4-4 5 5" />
								{/if}
							</svg>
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
