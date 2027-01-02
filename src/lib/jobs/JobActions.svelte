<script lang="ts">
import { activityPoller } from "#lib/activity/poller.ts";
import ConfirmDialog from "#lib/components/ConfirmDialog.svelte";
import type { JobAction, JobSummary } from "#lib/core/contract.ts";
import { readRefusal } from "#lib/session/refusal.ts";
import { textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { nameOf, removalWarning } from "./words.ts";

let {
	job,
	ondone,
}: {
	job: JobSummary;
	/** Shows the job as it is now, or leaves it when it is gone. */
	ondone: (action: JobAction) => unknown;
} = $props();

const labels: Record<JobAction, string> = {
	resume: "Resume",
	save: "Save now",
	check: "Check now",
	cancel: "Cancel",
	remove: "Remove",
};
const order = Object.keys(labels) as JobAction[];
const offered = $derived(order.filter((action) => job.actions.includes(action)));
const warning = $derived(removalWarning(job));

let pending = $state<JobAction>();
let problem = $state("");
let asking = $state(false);
const name = $derived(
	job.batch.jobs > 1 ? `${nameOf(job)}, job ${job.batch.position}` : nameOf(job),
);

async function run(action: JobAction) {
	if (pending) return;
	pending = action;
	problem = "";
	try {
		const response = await fetch(`/jobs/${encodeURIComponent(job.job)}/${action}`, {
			method: "POST",
			headers: { accept: "application/json" },
		});
		if (!response.ok) problem = (await readRefusal(response)).message;
		else {
			asking = false;
			activityPoller().nudge();
			await ondone(action);
		}
	} catch {
		problem = "Siluet did not answer. Try again.";
	} finally {
		pending = undefined;
	}
}
</script>

{#if offered.length}
	<!-- The buttons flow with whatever is around them. -->
	<div class={css({ display: "contents" })}>
		{#each offered as action (action)}
			{#if action === "remove"}
				<form
					class={css({ marginInlineStart: "auto" })}
					onsubmit={(event) => {
						event.preventDefault();
						void run("remove");
					}}
				>
					<button
						type="button"
						class={[
							textAction,
							css({
								color: "danger",
								textDecoration: "none",
								_hover: { textDecoration: "underline" },
							}),
						]}
						aria-label={`Remove job: ${name}`}
						aria-disabled={!!pending}
						onclick={() => {
							if (!pending) asking = true;
						}}
					>
						Remove job
					</button>
					<ConfirmDialog
						bind:open={asking}
						title="Remove this job?"
						action="Remove"
						pending={pending === "remove"}
						error={problem || null}
						trigger={null}
					>
						{#if warning}
							<p>{warning}</p>
						{/if}
						<p>
							This removes the job, its saved request and inputs no other job or draft uses. Files
							already saved stay in Gallery. This cannot be undone.
						</p>
					</ConfirmDialog>
				</form>
			{:else}
				<button
					type="button"
					class={textAction}
					aria-disabled={!!pending}
					aria-label={`${labels[action]}: ${name}`}
					onclick={() => run(action)}
				>
					{labels[action]}
				</button>
			{/if}
		{/each}
	</div>
	{#if problem && !asking}
		<p class={css({ width: "100%", color: "danger", fontSize: "0.85rem" })} role="alert">
			{problem}
		</p>
	{/if}
{/if}
