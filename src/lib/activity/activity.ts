import type { CopySummary } from "../jobs/history";
import type { ProviderId } from "../providers/connections";

/**
 * The `GET /activity` contract ([upload activity §3](../../../../docs/SPEC-upload-activity.md#3-activity)).
 * The response carries no prompt, filename, URL, key, upload ID or provider text.
 */

/** SPEC-upload-activity §5: the first attempt and 5 retries. */
export const sentAttemptLimit = 6;
/** Across both providers, including jobs still waiting for a submission response. */
export const fileDispatchLimit = 20;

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
	role?: string;
	copy?: number;
	file?: number;
	files: number;
	/** The upload entries ahead in the provider's line; null when not waiting in it. */
	ahead: number | null;
} & ({ [K in keyof ActivityFile]: ActivityFile[K] } | { [K in keyof ActivityFile]: null });
export type JobActivity = ActivityBase & { phase: JobPhase; progress?: number; hasUploads?: true };
export type DispatchMember = Pick<ActivityBase, "job" | "since"> & {
	position: number;
	attempt: number;
	phase: JobPhase;
};
/** An explicit Seedream multi-request dispatch. Its attempts do not share an upload. */
export type DispatchActivity = Pick<ActivityBase, "provider" | "name" | "since"> & {
	dispatch: string;
	requests: number;
	members: DispatchMember[];
};
export type DraftActivity = (UploadActivity | JobActivity) & {
	batch: string;
	href: string;
	counts: Record<JobPhase | UploadPhase, number>;
	members: (Pick<ActivityBase, "job" | "since"> & {
		position: number;
		phase: JobPhase | UploadPhase;
		progress?: number;
	})[];
};
export type ActivityItem = UploadActivity | JobActivity | DispatchActivity | DraftActivity;

/** How a job's active work ended. */
export type RecentPhase = "saved" | "completed" | "failed" | "uncertain";
/** The cause of a failed Save, for Jobs reconciliation and Activity announcements. */
export type SaveFailure = "download-failed" | "unsupported" | "webm";
type RecentJob = {
	batch?: string;
	member?: number;
	href?: string;
	phase: RecentPhase;
	job: string;
	saveFailure?: SaveFailure;
	/** Opaque identity of a saved set's committed manifest. */
	setRevision?: string;
};
export type RecentActivity = { name: string; time: number } & (
	| (RecentJob & { dispatch?: undefined })
	| (RecentJob & { dispatch: string; position: number; attempt: number })
	| { phase: "stopped"; dispatch: string; job?: undefined }
);

export type RecentUpload = {
	batch: string;
	file: number;
	copy: number;
	time: number;
	outcome: Exclude<CopySummary["outcome"], "reserved" | "granted" | "uploading" | "retrying">;
	uncertain: number;
};
export type Activity = {
	recentUploads?: RecentUpload[];
	items: ActivityItem[];
	/** Active items past the ones returned. */
	overflow: number;
	recent: RecentActivity[];
};

/** A saved set uses its committed revision as the outcome identity. */
export function activityEndingKey(
	outcome: RecentPhase | SaveFailure,
	time: number,
	setRevision?: string,
) {
	return `${outcome}:${setRevision ?? time}`;
}

export function recentJobEndingKey(ending: RecentActivity & RecentJob) {
	return activityEndingKey(ending.saveFailure ?? ending.phase, ending.time, ending.setRevision);
}

/** At most this many active items and recent transitions are returned. */
export const activityLimit = 20;
/** Recent transitions reach back this far. */
export const recentWindowMs = 10 * 60_000;
