<script lang="ts">
import { onMount } from "svelte";
import * as shell from "#lib/components/shell/studio-shell-styles.ts";
import { cx } from "#styled-system/css";
import { type Activity, isMoving, percent, stateTone, statusText } from "./activity.ts";
import * as strip from "./activity-strip-styles.ts";
import { activityPoller } from "./poller.ts";

const bodyId = $props.id();
let activity = $state.raw<Activity>();
let open = $state(false);
const items = $derived(activity?.items ?? []);
const first = $derived(items[0]);
const count = $derived.by(() => {
	if (!activity) return "Checking…";
	const total = items.length + activity.more;
	return total ? `${total} ${total === 1 ? "job" : "jobs"}` : "Nothing in progress";
});

onMount(() =>
	activityPoller().subscribe((next) => {
		activity = next;
	}),
);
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
		{#if !open && first}
			<span class={strip.lead} data-tone={stateTone(first)}>
				{first.title}
				· {statusText(first)}
			</span>
		{/if}
	</button>
	<div id={bodyId} class={cx(shell.frame, strip.body)} data-open={open ? "" : undefined}>
		<div class={strip.heading}>{@render summary()}</div>
		{#if items.length}
			<!-- biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics with list-style: none. -->
			<ul class={strip.items} role="list" aria-label="Jobs">
				{#each items as item (item.job)}
					{@const done = percent(item)}
					<li>
						<a class={strip.item} href="/jobs">
							<span class={strip.name}
								>{item.title} <span class={strip.provider}>· {item.provider}</span></span
							>
							{#if isMoving(item)}
								<div
									role="progressbar"
									class={strip.track}
									aria-label={item.title}
									aria-valuemin="0"
									aria-valuemax="100"
									aria-valuenow={done ?? undefined}
								>
									<div
										class={strip.range}
										data-state={done === null ? "indeterminate" : undefined}
										style:width={done === null ? undefined : `${done}%`}
									></div>
								</div>
							{/if}
							<span class={strip.status} data-tone={stateTone(item)}>{statusText(item)}</span>
						</a>
					</li>
				{/each}
			</ul>
		{/if}
		<a class={strip.all} href="/jobs"
			>{activity?.more ? `and ${activity.more} more` : "All jobs →"}</a
		>
	</div>
	<p class={shell.screenReaderText} role="status">
		{first ? `${first.title} · ${statusText(first).replace(/ \d+%$/, "")}` : ""}
	</p>
</section>
