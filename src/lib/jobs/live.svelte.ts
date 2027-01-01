import { onMount } from "svelte";
import { isMoving } from "#lib/activity/activity.ts";
import { activityPoller } from "#lib/activity/poller.ts";
import type { Activity, ActivityItem } from "#lib/core/contract.ts";

/** A provider can say something new at every check, so new details alone wait this long. */
const detailsMs = 5000;

/** What the poller knew when the jobs were last read, and when that was. */
type Read = { activity: Activity; at: number };

/** Whether the shown jobs are behind what the activity poller knows now. */
export function isBehind(
	shown: ActivityItem[],
	activity: Activity,
	last: Read | undefined,
	now: number,
) {
	if (!last) return true;
	const withDetails = now - last.at >= detailsMs;
	const versionOf = ({ job, state, paused, details }: ActivityItem) =>
		[job, state, !!paused, withDetails && details].join(" ");
	const stamp = ({ items, more, charging, files, deletion, catalog, inputs }: Activity) =>
		[catalog, deletion, files, inputs, more, ...items.map(versionOf), ...charging].join();
	const items = new Map(activity.items.map((item) => [item.job, item]));
	const left = !activity.more && shown.some((job) => isMoving(job) && !items.has(job.job));
	// A job can change and change back between two polls, and be read in the middle.
	const differs = shown.some((job) => {
		const item = items.get(job.job);
		return item && versionOf(item) !== versionOf(job);
	});
	return left || differs || stamp(last.activity) !== stamp(activity);
}

/**
 * Keeps the jobs of a component current while it is open. Progress comes from every activity poll.
 * When a job changes state, its charge arrives, its details change, the saved files change or saved
 * prompts are deleted, `refresh` reads the jobs again.
 */
export function followJobs(shown: () => ActivityItem[], refresh: () => Promise<unknown>) {
	let activity = $state.raw<Activity>();
	let last: Read | undefined;
	let refreshing = false;
	onMount(() =>
		activityPoller().subscribe(async (next) => {
			activity = next;
			if (refreshing || !isBehind(shown(), next, last, performance.now())) return;
			refreshing = true;
			try {
				await refresh();
				last = { activity: next, at: performance.now() };
			} catch {
				// The next poll tries again.
			} finally {
				refreshing = false;
			}
		}),
	);
	/** The job with its latest progress. */
	return <Job extends ActivityItem>(job: Job): Job => {
		const item = activity?.items.find((item) => item.job === job.job);
		return item?.state === job.state
			? { ...job, progress: item.progress, upload: item.upload }
			: job;
	};
}
