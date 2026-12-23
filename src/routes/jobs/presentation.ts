import type { JobSummary } from "#lib/server/services/jobs/summary.ts";
import { dispatchAttempt, jobLabel, uploadLineStatus } from "#lib/shared/activity/presentation.ts";
import { memberReasonText } from "#lib/shared/gallery/image-set.ts";
import { layerOperation } from "#lib/shared/gallery/positioned-layers.ts";
import { sentNoun } from "#lib/shared/image-studio/references.ts";
import { capitalised } from "#lib/shared/text.ts";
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
	if (job.extensionClosed) return job.tracking === "automatic";
	return (
		job.tracking === "automatic" ||
		job.state === "submitting" ||
		job.library === "waiting" ||
		job.library === "saving" ||
		retrying
	);
}

// What automatic Save has done with a completed result (D9).
type LibraryJob = Pick<Job, "video" | "library" | "operation" | "set" | "unsupportedImageResult">;
type OutcomeJob = LibraryJob &
	Pick<
		Job,
		| "state"
		| "extensionClosed"
		| "filePhase"
		| "ahead"
		| "file"
		| "throttled"
		| "batchId"
		| "tracking"
	>;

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
			// The status note explains the provider response.
			return job.unsupportedImageResult
				? "Not saved"
				: `Not saved · this ${kind} is outside the Gallery profile`;
		case "webm":
			return "Not saved · WebM or Matroska. Gallery keeps MP4 files only.";
		case "expired":
			return job.operation === layerOperation
				? "Not saved · the Gallery download window has expired"
				: "Not saved · the provider link has expired";
		case "needs-key":
			return "Download waits for the original API key";
		case "paused":
			return "Download paused";
		default:
			return "";
	}
}

export function stateText(job: OutcomeJob) {
	if (job.extensionClosed && job.state === "submitting") return "Submission paused";
	if (
		job.extensionClosed &&
		job.tracking === "paused" &&
		(job.state === "waiting" || job.state === "running")
	)
		return "Tracking paused";
	if (job.throttled && job.batchId) return "Not admitted · throttled";
	if (job.filePhase === "waiting") {
		if (job.file?.slots.some(({ assignment: c }) => c?.grantedTo && c.settledAt === null))
			return "Waiting for this batch’s upload";
		return uploadLineStatus(job.ahead);
	}
	if (job.filePhase === "unsent" && job.file?.slots.some((slot) => slot.assignment))
		return `${capitalised(sentNoun(job.file.sources, job.video))} not sent`;
	return (
		(job.filePhase &&
			fileStateLabel(
				job.filePhase,
				job.file?.slots ?? [],
				sentNoun(job.file?.sources, job.video),
			)) ??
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

export type JobUpdate = {
	text: string;
	positions: Record<string, string>;
	captured?: Record<number, string>;
};

// Classification can commit one poll before the Gallery manifest. A capture
// supersedes the member outcome, unless the summary already says the same thing.
export function announcementUpdate(
	job: Pick<Job, "library" | "set">,
	{
		update: text,
		captured,
		published,
	}: { update: string; captured?: Record<number, string>; published?: string },
): JobUpdate {
	const positions: JobUpdate["positions"] = {};
	for (const [position, label] of Object.entries(captured ?? {}))
		positions[position] = `Image ${position}: ${label}.`;
	if (job.library === "saved" || captured)
		for (const member of job.set?.members ?? []) {
			const { position, state } = member;
			if (state === "saved" && published) positions[position] = `Image ${position}: ${published}.`;
			else if (state !== "saved" && !captured?.[position])
				positions[position] = `Image ${position} was ${state}. ${memberReasonText[member.reason]}`;
		}
	return { text, positions, captured };
}

export function announcementLabel(
	job: Pick<Job, "id" | "modelDisplay" | "batchId" | "slot" | "attempt">,
) {
	const name = job.modelDisplay.name;
	return job.batchId != null && job.slot != null && job.attempt != null
		? dispatchAttempt(name, job.batchId, job.slot, job.attempt)
		: jobLabel(name, job.id);
}

/** The live region changes only for a new outcome or a changed position. */
export function jobAnnouncement(label: string, update: JobUpdate, previous?: JobUpdate) {
	const changes = update.text && update.text !== previous?.text ? [`${update.text}.`] : [];
	if (previous)
		for (const [position, message] of Object.entries(update.positions)) {
			const before = previous.positions[position];
			// Activity announces publication. Jobs only adds changes to previously observed originals.
			if (
				before &&
				before !== message &&
				update.captured?.[+position] !== update.text &&
				(update.text || previous.captured?.[+position])
			)
				changes.push(message);
		}
	if (!changes.length) return undefined;
	return `${label}. ${changes.join(" ")}`;
}
