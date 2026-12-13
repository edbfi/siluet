import type { JobSummary } from "#lib/server/services/jobs/summary.ts";
import { dispatchAttempt, jobLabel, uploadLineStatus } from "#lib/shared/activity/presentation.ts";
import { memberReasonText } from "#lib/shared/gallery/image-set.ts";
import { fileStateLabel } from "./file-state";

export type Job = JobSummary;

export const outcomeLabels = {
	unsent: "Not submitted",
	pending: "Pending",
	uncertain: "May have been submitted",
	successful: "Successful",
	paused: "Tracking paused",
	failed: "Failed",
	rejected: "Rejected",
};
export const stopReasons = {
	finished: "Dispatch finished.",
	expired: "The two-minute authorization expired.",
	terms: "Reviewed terms or credential changed.",
	rejection: "The provider rejected this payload.",
	interrupted: "Dispatch was interrupted.",
	cooldown: "The provider cooldown exceeded the dispatch window.",
};
export const walletReasons = {
	missing: "A balance reading is missing.",
	overlap: "Other jobs may have overlapped this attempt.",
	uncertain: "The submission outcome is uncertain.",
	"upload-uncertain": "An upload attempt had an uncertain outcome.",
};
const states = {
	unsent: "Not submitted",
	submitting: "Submitting",
	unknown: "May have been submitted",
	rejected: "Submission rejected",
	waiting: "Waiting",
	running: "Running",
	completed: "Completed",
	failed: "Job failed",
};
export const filters = [
	["all", "All"],
	["active", "Active"],
	["attention", "Needs attention"],
	["saved", "Saved"],
] as const;
export function active(job: Job, retrying: boolean) {
	return (
		job.tracking === "automatic" ||
		job.state === "submitting" ||
		job.library === "waiting" ||
		job.library === "saving" ||
		retrying
	);
}

// What automatic Save has done with a completed result (D9).
type LibraryJob = Pick<Job, "video" | "library" | "set" | "unsupportedSet">;
type OutcomeJob = LibraryJob &
	Pick<Job, "state" | "filePhase" | "ahead" | "file" | "throttled" | "batchId" | "tracking">;

export function libraryText(job: LibraryJob, progress?: { saved: number; requested: number }) {
	const kind = job.video ? "video" : "image";
	switch (job.library) {
		case "waiting":
			return "Waiting to download";
		case "saving":
			return progress ? `Saving ${progress.saved} of ${progress.requested}` : "Saving to Gallery";
		case "saved":
			return job.set && job.set.saved < job.set.requested
				? `Saved ${job.set.saved} of ${job.set.requested}`
				: "Saved";
		case "failed":
			return "Download failed";
		case "removed":
			return "Removed from Gallery";
		case "unavailable":
			return "File missing from Gallery";
		case "unsupported":
			// A set the provider returned out of shape: the status note says why.
			return job.unsupportedSet
				? "Not saved"
				: `Not saved · this ${kind} is outside the Gallery profile`;
		case "webm":
			return "Not saved · WebM or Matroska. Gallery keeps MP4 files only.";
		case "expired":
			return "Not saved · the provider link has expired";
		case "needs-key":
			return "Download waits for the original API key";
		case "paused":
			return "Download paused until status is refreshed";
		default:
			return "";
	}
}

export function stateText(job: OutcomeJob) {
	if (job.throttled && job.batchId) return "Not admitted · throttled";
	if (job.filePhase === "waiting") {
		if (job.file?.slots.some(({ assignment: c }) => c?.grantedTo && c.settledAt === null))
			return "Waiting for this batch’s upload";
		return uploadLineStatus(job.ahead);
	}
	if (job.filePhase === "unsent" && job.file?.slots.some((slot) => slot.assignment))
		return job.video ? "Video not sent" : "Edit not sent";
	return (
		(job.filePhase && fileStateLabel(job.filePhase, job.file?.slots ?? [], job.video)) ??
		states[job.state]
	);
}

/** Durable Jobs outcomes beyond the shared Activity phases. */
export function jobUpdate(job: OutcomeJob) {
	switch (job.library) {
		case "expired":
		case "needs-key":
		case "paused":
		case "removed":
		case "unavailable":
			return libraryText(job);
		case "saved": {
			const set = job.set;
			return set && set.saved < set.requested
				? `Gallery is missing ${set.requested - set.saved} of ${set.requested} requested images`
				: "";
		}
	}
	if (
		job.state === "unsent" ||
		(job.throttled && job.batchId) ||
		job.filePhase === "unsent" ||
		job.filePhase === "stored" ||
		job.filePhase === "upload-unknown" ||
		job.filePhase === "upload-rejected"
	)
		return stateText(job);
	if (job.state === "waiting" || job.state === "running") {
		if (job.tracking === "paused") return "Tracking paused";
		if (job.tracking === "resting") return "Automatic checks will resume";
		if (job.tracking === "manual") return "Automatic checks have ended";
	}
	return "";
}

export type JobUpdate = { text: string; set: Job["set"] };

/** The live region changes only for a new outcome or a changed failed position. */
export function jobAnnouncement(
	job: Pick<Job, "id" | "modelDisplay" | "batchId" | "slot" | "attempt">,
	update: JobUpdate,
	previous?: JobUpdate,
) {
	const changes = update.text === previous?.text ? [] : [`${update.text}.`];
	const { set } = update;
	// A retry can settle a missing position without saving another image.
	if (previous?.set && set) {
		for (const member of set.members) {
			if (member.state === "saved") continue;
			const before = previous.set.members.find(({ position }) => position === member.position);
			if (before && (before.state !== member.state || before.reason !== member.reason))
				changes.push(
					`Image ${member.position} was ${member.state}. ${memberReasonText[member.reason]}`,
				);
		}
	}
	if (!changes.length) return undefined;
	const name = job.modelDisplay.name;
	const label =
		job.batchId !== null && job.slot !== null && job.attempt !== null
			? dispatchAttempt(name, job.batchId, job.slot, job.attempt)
			: jobLabel(name, job.id);
	return `${label}. ${changes.join(" ")}`;
}
