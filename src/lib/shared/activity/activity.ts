import type { ProviderId } from "../providers/connections";

/**
 * The `GET /activity` contract ([upload activity §3](../../../../docs/SPEC-upload-activity.md#3-activity)).
 * Every field is a number, a phase or a fixed name: never a prompt, filename, URL, key,
 * upload ID or provider text.
 */

/** What an upload is waiting for before its next attempt. */
export type ActivityWait = "line" | "window" | "hold" | "backoff";

/**
 * The current file of an upload, as the in-memory progress map holds it. `sent` counts the file
 * bytes the transfer has read, which run ahead of the wire; `confirming` is set once the whole
 * body is produced and the receipt is pending, when the figure gives way to an indeterminate bar.
 */
export type ActivityFile = {
	position: number;
	sent: number;
	total: number;
	attempt: number;
	wait: ActivityWait | null;
	waitUntil: number | null;
	confirming: boolean;
};

/** A file job before its model request: claimed, uploading, or submitting after its uploads. */
export type UploadPhase = "queued" | "uploading" | "submitting";
/** Any other active job: submitting without files, tracked at the provider, or being saved. */
export type JobPhase = "submitting" | "tracking" | "saving";

type ActivityBase = {
	job: string;
	provider: ProviderId;
	kind: "image" | "video";
	/** The model's display name. */
	name: string;
	/** When the job entered its current phase. */
	since: number;
};
/** A file job's upload. The current-file fields are null when no file is in flight. */
export type UploadActivity = ActivityBase & {
	phase: UploadPhase;
	files: number;
	/** The jobs ahead in the provider's line; null when not waiting in it. */
	ahead: number | null;
} & ({ [K in keyof ActivityFile]: ActivityFile[K] } | { [K in keyof ActivityFile]: null });
export type JobActivity = ActivityBase & { phase: JobPhase };
export type ActivityItem = UploadActivity | JobActivity;

/** How a job's active work ended, for announcements. */
export type RecentPhase = "saved" | "completed" | "failed";
export type RecentActivity = { job: string; phase: RecentPhase; time: number };

export type Activity = {
	items: ActivityItem[];
	/** Active items past the ones returned. */
	overflow: number;
	recent: RecentActivity[];
};

/** At most this many active items and recent transitions are returned. */
export const activityLimit = 20;
/** Recent transitions reach back this far. */
export const recentWindowMs = 10 * 60_000;

export const isUploadActivity = (item: ActivityItem): item is UploadActivity => "files" in item;
