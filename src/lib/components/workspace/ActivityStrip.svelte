<script lang="ts">
import { Progress } from "@ark-ui/svelte/progress";
import { onMount } from "svelte";
import type { Activity, ActivityItem } from "#lib/shared/activity/activity.ts";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import {
	activityAnnouncements,
	activityFigure,
	activityStatus,
} from "#lib/shared/activity/presentation.ts";
import { seedreamProviderNames } from "#lib/shared/image-studio/seedream-options.ts";
import { cx } from "#styled-system/css";
import { strip } from "./activity-strip-styles.ts";
import { shell } from "./studio-shell-styles.ts";

let { hash }: { hash: string } = $props();
const bodyId = $props.id();
let activity = $state.raw<Activity>();
let open = $state(false);
let announcement = $state({ id: 0, text: "" });
const first = $derived(activity?.items[0]);
const total = $derived(activity ? activity.items.length + activity.overflow : 0);
const count = $derived(total ? `${total} active` : activity ? "Nothing in progress" : "Checking…");
const identity = (item: ActivityItem) => ("dispatch" in item ? item.dispatch : item.job);
const title = (item: ActivityItem) => ("dispatch" in item ? `${item.name} dispatch` : item.name);

onMount(() => {
	const announce = activityAnnouncements(Date.now());
	return activityPoller().subscribe((next) => {
		activity = next;
		const text = announce(next);
		if (text) announcement = { id: announcement.id + 1, text };
	});
});
</script>

<section class={strip.root} aria-label="Activity">
	<button
		type="button"
		class={strip.toggle}
		aria-expanded={open}
		aria-controls={bodyId}
		onclick={() => (open = !open)}
	>
		<span class={strip.title}>Activity</span><span class={strip.muted}>{count}</span>
		<svg class={cx(shell.icon, strip.icon)} viewBox="0 0 24 24" aria-hidden="true">
			<path d="m6 9 6 6 6-6" />
		</svg>
		{#if first && !open}
			<span class={strip.lead}>{title(first)} · {activityStatus(first)}</span>
		{/if}
	</button>
	<div id={bodyId} class={cx(shell.frame, strip.body)} data-open={open ? "" : undefined}>
		<div class={strip.heading}>
			<span class={strip.title}>Activity</span><span class={strip.muted}>{count}</span>
		</div>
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
							{#if figure !== null}
								<span aria-hidden="true">{figure}%</span>
							{/if}
							<div class={strip.stages}>
								{#if "dispatch" in item}
									{#each item.members as member (member.job)}
										<span class={strip.marker} aria-hidden="true"></span>
									{/each}
								{:else}
									{@const uploading = item.phase === "queued" || item.phase === "uploading"}
									{#if !uploading && ("files" in item || item.hasUploads)}
										<span class={strip.marker} data-done aria-hidden="true"></span>
									{/if}
									{#if item.phase === "saving"}
										<span class={strip.marker} data-done aria-hidden="true"></span>
									{/if}
									{#if figure !== null || confirming}
										<Progress.Root value={figure}>
											<Progress.Track
												class={strip.track}
												aria-label={`${item.name} ${activityStatus(item)}`}
												aria-valuetext={figure !== null && uploading
													? `About ${figure}% read for transfer`
													: undefined}
											>
												<Progress.Range class={strip.range} />
											</Progress.Track>
										</Progress.Root>
									{:else}
										<span class={strip.marker} aria-hidden="true"></span>
									{/if}
									{#if uploading}
										<span class={strip.marker} aria-hidden="true"></span>
									{/if}
									{#if item.phase !== "saving"}
										<span class={strip.marker} aria-hidden="true"></span>
									{/if}
								{/if}
							</div>
							<span class={strip.status}>{activityStatus(item)}</span>
							<span class={shell.screenReaderText}>{identity(item).slice(0, 8)}</span>
						</a>
					</li>
				{/each}
			</ul>
		{:else if activity}
			<p class={strip.empty}>Queued jobs appear here.</p>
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
