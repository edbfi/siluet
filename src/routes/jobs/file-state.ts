import { sentAttemptLimit, type UploadActivity } from "#lib/shared/activity/activity.ts";
import { activityStatus, uploadLineStatus } from "#lib/shared/activity/presentation.ts";
import type { SlotSources } from "#lib/shared/image-studio/references.ts";
import { providerNames } from "#lib/shared/providers/connections.ts";
import { capitalised } from "#lib/shared/text.ts";
import type { Job } from "./presentation";

export type FileSlot = NonNullable<Job["file"]>["slots"][number];

// One file slot's upload, by its 1-based reference position.
const slotStates = {
	reserved: "Waiting for upload",
	granted: "Starting upload",
	cancelled: "Upload cancelled",
	unsent: "Not sent",
	uploading: "Uploading",
	retrying: "Waiting to retry",
	stored: "File uploaded",
	unusable: "File uploaded · link unusable",
	unknown: "Upload outcome unknown",
	rejected: "Upload rejected",
} as const;

/** Activity and Jobs poll independently. A completed send must not regain its old progress bar. */
export function fileSlotProgress(
	slot: FileSlot,
	upload: UploadActivity | undefined,
	snapshotAt: number,
) {
	if (!upload?.attempt || upload.position !== slot.position) return;
	if (
		slot.assignment &&
		(slot.assignment.settledAt !== null ||
			upload.file !== slot.assignment.file ||
			upload.copy !== slot.assignment.copy)
	)
		return;
	if (slot.outcome !== "unsent" && slot.outcome !== "uploading" && slot.outcome !== "retrying")
		return;
	// A refused connection rolls back its attempt number before backoff. Until the
	// transfer pulls bytes, a new send looks just like that stale Activity snapshot.
	if (slot.outcome === "retrying" && !upload.wait && upload.sent === 0) return;
	// A DNS failure can start backoff with the same attempt number as an expired hold.
	if (upload.wait && upload.waitUntil !== null && upload.waitUntil <= snapshotAt) return;
	if (upload.attempt < slot.attempts) return;
	if (upload.attempt === slot.attempts && (upload.wait || slot.outcome === "retrying")) return;
	return upload;
}

/** Activity names the next attempt during a wait. Only earlier attempts have been sent. */
export function fileSlotLabel(
	slot: FileSlot,
	provider: Job["provider"],
	live?: UploadActivity,
	now = Date.now(),
) {
	const status = live
		? activityStatus(live, false)
		: slotStates[slot.assignment?.outcome ?? slot.outcome];
	let label = `${capitalised(slot.label)} · ${status}`;
	if (live?.wait && live.waitUntil !== null && live.waitUntil > now)
		label += ` · about ${Math.ceil((live.waitUntil - now) / 1000)} s`;
	const attempts = live?.attempt ? live.attempt - Number(!!live.wait) : slot.attempts;
	if (live ? live.wait : slot.outcome === "retrying")
		label += ` · ${attempts} of ${sentAttemptLimit} attempts sent`;
	else if (attempts) label += ` · Attempt ${attempts} of ${sentAttemptLimit}`;
	if (!slot.uncertain) return label;
	const copies =
		slot.uncertain === 1
			? "1 uncertain attempt may have left a copy"
			: `${slot.uncertain} uncertain attempts may have left copies`;
	const retention =
		provider === "poyo"
			? "Poyo.ai deletes uploads after 72 hours."
			: "ToAPIs keeps uploads for the account’s retention period, 30 days by default.";
	return `${label}. ${copies} on ${providerNames[provider]}. ${retention}`;
}

// A local-file edit's upload and edit boundary, when it says more than the job state.
const editStates = {
	waiting: uploadLineStatus(),
	claimed: "Preparing upload",
	uploading: "Uploading file",
	uploaded: "File uploaded · preparing edit",
	editing: "Submitting edit",
	unsent: "No upload or edit sent",
	stored: "File uploaded · edit not sent",
	"upload-unknown": "Upload outcome unknown · edit not sent",
	"edit-unknown": "May have been submitted",
	"upload-rejected": "Upload rejected · edit not sent",
	"edit-recorded": null,
} as const;

// A local-frame video's (G8c): the same boundaries, with the video in place of the edit.
const videoStates: Record<keyof typeof editStates, string | null> = {
	...editStates,
	uploaded: "File uploaded · preparing video",
	editing: "Submitting video",
	unsent: "No upload or video sent",
	stored: "File uploaded · video not sent",
	"upload-unknown": "Upload outcome unknown · video not sent",
	"upload-rejected": "Upload rejected · video not sent",
};

/** A frame takes "the" in a sentence ("Uploading the starting frame"); other slots keep theirs. */
const named = (label: string) => (/^(starting|ending) frame/.test(label) ? `the ${label}` : label);

/**
 * The phase label, counted from the file slots when a job uploads more than one file. A video's
 * local frames (G8c) say "video" where an edit says "edit".
 */
export function fileStateLabel(
	phase: NonNullable<Job["filePhase"]>,
	slots: readonly Pick<FileSlot, "outcome" | "label" | "position">[],
	video = false,
): string | null {
	const fileStates = video ? videoStates : editStates;
	const what = video ? "video" : "edit";
	const total = slots.length;
	if (phase === "uploading") {
		const current = slots.findIndex(
			({ outcome }) => outcome === "uploading" || outcome === "retrying",
		);
		if (current < 0) return fileStates.uploading;
		const retrying = slots[current].outcome === "retrying";
		if (total === 1) return retrying ? "Waiting to retry upload" : fileStates.uploading;
		const action = retrying ? "Waiting to retry" : "Uploading";
		return `${action} ${named(slots[current].label)} · file ${current + 1} of ${total}`;
	}
	if (total < 2) return fileStates[phase];
	// An unusable link was still uploaded.
	const uploaded = slots.filter(
		({ outcome }) => outcome === "stored" || outcome === "unusable",
	).length;
	const waiting = slots.some(({ outcome }) => outcome === "unsent");
	switch (phase) {
		case "uploaded":
			return waiting
				? `${uploaded} of ${total} files uploaded`
				: `${total} files uploaded · preparing ${what}`;
		case "stored":
			return `${uploaded} of ${total} files uploaded · ${what} not sent`;
		default:
			return fileStates[phase];
	}
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * A file job's count line: its source and reference images by role, a video's frames by role
 * (G8c), or its references without roles, then its files.
 */
export function fileCountLabel(file: {
	readonly references: number;
	readonly slots: { readonly length: number };
	readonly sources?: SlotSources | { readonly frames: readonly ("start" | "end")[] };
}) {
	const files = plural(file.slots.length, "file");
	if (!file.sources) return `${plural(file.references, "reference")} · ${files}`;
	if ("frames" in file.sources)
		return [
			...file.sources.frames.map((role) => (role === "start" ? "Starting frame" : "Ending frame")),
			files,
		].join(" · ");
	if ("elementViews" in file.sources)
		return [
			...(file.sources.references ? [plural(file.sources.references, "image")] : []),
			...file.sources.elementViews.map((n, i) => `@Element${i + 1} · ${plural(n, "view")}`),
			files,
		].join(" · ");
	const { references, guides } = file.sources;
	return [
		plural(references, "source image"),
		...(guides ? [plural(guides, "reference image")] : []),
		files,
	].join(" · ");
}
