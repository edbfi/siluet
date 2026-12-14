import type { ImageJob, JobState } from "../../db/image-job-store";

export const jobSummaryState = (job: Pick<ImageJob, "state" | "skipped">): JobState | "unsent" =>
	job.skipped ? "unsent" : job.state;

export function isActive(job: ImageJob) {
	return job.state === "waiting" || job.state === "running";
}
