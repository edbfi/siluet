import type { JobSummary } from "#lib/core/contract.ts";
import { type MediaItem, shownAs } from "#lib/core/media.ts";

type Result = { job: Pick<JobSummary, "job" | "batch" | "promptLine">; item: MediaItem };

/** A new batch can fill the whole strip. Keep the owner's choices while they are still available. */
export function previewJobs<Job extends Pick<JobSummary, "files">>(
	jobs: Job[],
	selected?: string,
	reference?: string,
) {
	return jobs.filter(
		({ files }, index) => index < 12 || files.some(({ id }) => id === selected || id === reference),
	);
}

/**
 * The image to compare one with: from the same job, or else from the same press of Send, or else made
 * with a saved prompt that has the same first line as shown, or else any. Among equals it is the
 * nearest, and the older of two.
 */
export function counterpart<R extends Result>(results: R[], current: R): R | undefined {
	const at = results.indexOf(current);
	const kinship = ({ job }: R) => {
		if (job.job === current.job.job) return 0;
		if (job.batch.id === current.job.batch.id) return 1;
		return job.promptLine && job.promptLine === current.job.promptLine ? 2 : 3;
	};
	return results
		.map((result, index) => ({ result, by: index - at }))
		.filter(({ result, by }) => by && shownAs(result.item.type) === "image")
		.sort(
			(a, b) =>
				kinship(a.result) - kinship(b.result) || Math.abs(a.by) - Math.abs(b.by) || b.by - a.by,
		)[0]?.result;
}
