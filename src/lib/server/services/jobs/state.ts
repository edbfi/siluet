import type { ImageJob, JobState, StatusNote } from "../../db/image-job-store";

export const jobSummaryState = (job: Pick<ImageJob, "state" | "skipped">): JobState | "unsent" =>
	job.skipped ? "unsent" : job.state;

/** Retry can repeat a failed status read. Contract, credential and format holds stay closed. */
export function recoverableSavePause(reason: StatusNote | null) {
	return (
		reason === "authorization" ||
		reason === "missing-task" ||
		reason === "unknown-status" ||
		reason === "status-size"
	);
}

export function isActive(job: ImageJob) {
	return job.state === "waiting" || job.state === "running";
}
