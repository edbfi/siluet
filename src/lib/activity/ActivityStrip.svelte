<script lang="ts">
import { usePopover } from "@ark-ui/svelte/popover";
import { onMount } from "svelte";
import Icon from "#lib/components/Icon.svelte";
import * as shell from "#lib/components/shell/studio-shell-styles.ts";
import { afterNavigate } from "$app/navigation";
import { type Activity, isMoving, stateTone, statusText } from "./activity.ts";
import * as strip from "./activity-strip-styles.ts";
import ProgressBar from "./ProgressBar.svelte";
import { activityPoller } from "./poller.ts";

const bodyId = $props.id();
let activity = $state.raw<Activity>();
const panel = usePopover(() => ({
	id: bodyId,
	portalled: false,
	positioning: { placement: "bottom-start", gutter: 8, overflowPadding: 12 },
}));
const trigger = $derived(panel().getTriggerProps());
afterNavigate(() => panel().setOpen(false));
const items = $derived(activity?.items ?? []);
const first = $derived(items[0]);
const total = $derived(items.length + (activity?.more ?? 0));
const count = $derived(total ? `${total} ${total === 1 ? "job" : "jobs"}` : "Nothing in progress");

onMount(() =>
	activityPoller().subscribe((next) => {
		activity = next;
	}),
);
</script>

{#if first || panel().open}
	<section class={strip.root} aria-label="Activity">
		<button
			{...trigger}
			type="button"
			class={strip.toggle}
			aria-controls={panel().open ? trigger["aria-controls"] : undefined}
			aria-label={`Activity, ${count}`}
			title={first ? `${first.title} · ${statusText(first)}` : count}
			data-tone={first && stateTone(first)}
		>
			{total ? count : "Activity"} <Icon name="open" />
		</button>
		{#if panel().open}
			<div {...panel().getPositionerProps()} class={strip.positioner}>
				<div {...panel().getContentProps()} class={strip.body} role="dialog" aria-label="Activity">
					<div class={strip.heading}>
						<span {...panel().getTitleProps()}>Activity</span>
						<span class={strip.muted}>{count}</span>
					</div>
					{#if items.length}
						<!-- biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics with list-style: none. -->
						<ul class={strip.items} role="list" aria-label="Jobs">
							{#each items as item (item.job)}
								<li>
									<a class={strip.item} href={`/jobs/${encodeURIComponent(item.job)}`}>
										<span class={strip.name}
											>{item.title} <span class={strip.provider}>· {item.provider}</span></span
										>
										{#if isMoving(item)}
											<ProgressBar {item} />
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
			</div>
		{/if}
	</section>
{/if}
<p class={shell.screenReaderText} role="status">
	{first ? `${first.title} · ${statusText(first).replace(/ \d+%$/, "")}` : ""}
</p>
