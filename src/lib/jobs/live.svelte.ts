import { onMount } from "svelte";
import { type Activity, isMoving } from "#lib/activity/activity.ts";
import { activityPoller } from "#lib/activity/poller.ts";
import type { JobSummary } from "./types.ts";

/** Page loads that show jobs depend on it. */
export const jobsKey = "siluet:jobs";
/** Page loads that show models and prices depend on it. */
export const modelsKey = "siluet:models";

/** Whether the shown jobs are behind what the activity poller knows. */
export function isBehind(shown: JobSummary[], activity: Activity, seen: string | undefined) {
	const items = new Map(activity.items.map((item) => [item.job, item]));
	const left = !activity.more && shown.some((job) => isMoving(job) && !items.has(job.job));
	// A job can change and change back between two polls, and be read in the middle.
	const differs = shown.some((job) => {
		const item = items.get(job.job);
		return item && (item.state !== job.state || !!item.paused !== !!job.paused);
	});
	return left || differs || seen !== stamp(activity);
}
export const stamp = ({ items, more, charging }: Activity) =>
	[
		more,
		...items.map(({ job, state, paused }) => `${job} ${state} ${!!paused}`),
		...charging,
	].join();

/**
 * Keeps the jobs of a component current while it is open. Progress comes from every activity poll.
 * When a job changes state or its charge arrives, `refresh` reads the jobs again.
 */
export function followJobs(shown: () => JobSummary[], refresh: () => Promise<unknown>) {
	let activity = $state.raw<Activity>();
	let seen: string | undefined;
	let refreshing = false;
	onMount(() =>
		activityPoller().subscribe(async (next) => {
			activity = next;
			if (refreshing || !isBehind(shown(), next, seen)) return;
			refreshing = true;
			const now = stamp(next);
			try {
				await refresh();
				seen = now;
			} catch {
				// The next poll tries again.
			} finally {
				refreshing = false;
			}
		}),
	);
	/** The job with its latest progress. */
	return <Job extends JobSummary>(job: Job): Job => {
		const item = activity?.items.find((item) => item.job === job.job);
		return item?.state === job.state
			? { ...job, progress: item.progress, upload: item.upload }
			: job;
	};
}
