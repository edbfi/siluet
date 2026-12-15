import { type Activity, recentJobEndingKey } from "#lib/shared/activity/activity.ts";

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
