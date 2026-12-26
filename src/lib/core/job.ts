export const jobStates = [
	/** Local files are being sent. Safe to retry. */
	"uploading",
	/** Held until the provider's rate limit allows a submission. */
	"waiting",
	/** Written to the database, then sent once. */
	"submitting",
	"running",
	/** The provider waits for something, such as a mask. */
	"needs-input",
	/** Result files are being saved. Safe to retry until their links expire. */
	"saving",
	/** Every result file is saved. */
	"done",
	/** The result exists but not every file is saved yet. */
	"not-saved",
	"failed",
	/** The reply was lost. Never sent again. The user decides. */
	"uncertain",
	/** Stopped before anything was sent to the provider. */
	"not-sent",
	/** Another job took over the same provider task. */
	"continued",
] as const;
export type JobState = (typeof jobStates)[number];

/** Nothing has reached the provider, so the user can still cancel. */
export const isUnsent = (state: JobState) => state === "uploading" || state === "waiting";
