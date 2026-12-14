import { type Activity, recentJobEndingKey } from "#lib/shared/activity/activity.ts";
import type { PageProps } from "./$types";
import { active, type Job } from "./presentation";

export const historyPollMs = 2000;

/** Compare terminal revisions as well as running phases so equal-time saves still refresh. */
export function historyChanges(
	activity: Activity,
	activityStates: ReadonlyMap<string, string | null>,
) {
	const changes = new Set<string>();
	function compare(id: string, state: string) {
		const previous = activityStates.get(id);
		if (previous !== state) changes.add(`${id}:${previous}:${state}`);
	}
	for (const item of activity.items) {
		if ("dispatch" in item && !activityStates.has(item.dispatch)) compare(item.dispatch, "open");
		for (const job of "members" in item ? item.members : [item])
			compare(job.job, `${job.phase}:${job.since}`);
	}
	for (const ending of activity.recent) {
		if (ending.phase === "stopped") compare(ending.dispatch, ending.phase);
		else compare(ending.job, recentJobEndingKey(ending));
	}
	return changes;
}

// This reloads local history. Only the server schedules provider status reads.
export function historyRefreshDelay(data: PageProps["data"], jobs: readonly Job[]) {
	const { now } = data;
	let delay =
		data.polling || data.batches.some((batch) => !batch.reason) ? historyPollMs : Infinity;
	if (data.checksResumeAt !== null)
		delay = Math.min(delay, Math.max(0, data.checksResumeAt - now) + 50);
	for (const job of jobs) {
		// Automatic Save has no read schedule of its own here; check its local progress.
		if (active(job, !!data.retrying[job.id])) delay = Math.min(delay, historyPollMs);
		// A provider hold and the next span's start each reload when they arrive.
		for (const at of [job.nextReadAt, job.checksResumeAt])
			if (at && at > now) delay = Math.min(delay, at - now + 50);
		// Reload when a cooldown ends so its line disappears.
		if (job.submitAfter && job.submitAfter > now)
			delay = Math.min(delay, job.submitAfter - now + 50);
	}
	return delay;
}
