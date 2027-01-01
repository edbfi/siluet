<script lang="ts">
import { usePopover } from "@ark-ui/svelte/popover";
import { onMount } from "svelte";
import Icon from "#lib/components/Icon.svelte";
import type { Activity } from "#lib/core/contract.ts";
import { css } from "#styled-system/css";
import { afterNavigate } from "$app/navigation";
import { page } from "$app/state";
import { isMoving, newResult, stateTone, statusText } from "./activity.ts";
import * as styles from "./activity-styles.ts";
import ProgressBar from "./ProgressBar.svelte";
import { activityPoller } from "./poller.ts";

const bodyId = $props.id();
let activity = $state.raw<Activity>();
let ready = $state<string>();
let button = $state<HTMLButtonElement>();
let focused = $state(false);
const panel = usePopover(() => ({
	id: bodyId,
	portalled: false,
	onOpenChange: ({ open }) => {
		if (!open) ready = undefined;
	},
	// Ark restores focus on the next frame, after an idle trigger would disappear.
	onEscapeKeyDown: () => button?.focus({ preventScroll: true }),
	positioning: { placement: "bottom-start", gutter: 8, overflowPadding: 12 },
}));
const trigger = $derived(panel().getTriggerProps());
$effect(() => {
	if (ready && page.route.id === "/jobs/[id]" && page.params.id === ready) ready = undefined;
});
afterNavigate(() => {
	if (panel().open) panel().setOpen(false);
});
const items = $derived(activity?.items ?? []);
const first = $derived(items[0]);
const tone = $derived(first && stateTone(first));
const total = $derived(items.length + (activity?.more ?? 0));
const count = $derived(total ? `${total} ${total === 1 ? "job" : "jobs"}` : "Nothing in progress");

onMount(() =>
	activityPoller().subscribe((next) => {
		ready = newResult(activity, next, ready);
		activity = next;
	}),
);
</script>

{#if first || ready || panel().open || focused}
	<section class={styles.root} aria-label="Activity">
		<button
			{...trigger}
			bind:this={button}
			onfocusin={() => (focused = true)}
			onfocusout={() => (focused = false)}
			type="button"
			class={styles.toggle}
			aria-controls={panel().open ? trigger["aria-controls"] : undefined}
			aria-label={`Activity, ${count}${tone && first ? `, ${statusText(first)}` : ""}${ready ? ", result ready" : ""}`}
			title={first ? `${first.title} · ${statusText(first)}` : ready ? "Result ready" : count}
			data-tone={tone}
		>
			{total ? count : ready ? "Result ready" : "Activity"}
			<Icon name={tone ? "warning" : ready ? "check" : "open"} />
		</button>
		{#if panel().open}
			<div {...panel().getPositionerProps()} class={styles.positioner}>
				<div {...panel().getContentProps()} class={styles.body} role="dialog" aria-label="Activity">
					<div class={styles.heading}>
						<span {...panel().getTitleProps()}>Activity</span>
						<span class={styles.muted}>{count}</span>
					</div>
					{#if ready}
						<a class={styles.all} href={`/jobs/${encodeURIComponent(ready)}`}>View latest result</a>
					{/if}
					{#if items.length}
						<!-- biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics with list-style: none. -->
						<ul class={styles.items} role="list" aria-label="Jobs">
							{#each items as item (item.job)}
								<li>
									<a class={styles.item} href={`/jobs/${encodeURIComponent(item.job)}`}>
										<span class={styles.name}
											>{item.title} <span class={styles.provider}>· {item.provider}</span></span
										>
										{#if isMoving(item)}
											<ProgressBar {item} />
										{/if}
										<span class={styles.status} data-tone={stateTone(item)}
											>{statusText(item)}</span
										>
									</a>
								</li>
							{/each}
						</ul>
					{/if}
					<a class={styles.all} href="/jobs"
						>{activity?.more ? `and ${activity.more} more` : "All jobs →"}</a
					>
				</div>
			</div>
		{/if}
	</section>
{/if}
<p class={css({ srOnly: true })} role="status">
	{ready ? "A result is ready." : ""}
	{first ? `${first.title} · ${statusText(first).replace(/ \d+%$/, "")}` : ""}
</p>
