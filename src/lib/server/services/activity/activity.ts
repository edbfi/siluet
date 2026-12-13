import {
	type Activity,
	type ActivityItem,
	activityLimit,
	type DispatchActivity,
	type JobPhase,
	type RecentActivity,
	recentWindowMs,
	type UploadActivity,
	type UploadPhase,
} from "../../../shared/activity/activity";
import { modelName } from "../../../shared/media-catalog/model-name";
import { activityRows } from "../../db/activity-store";
import type { FilePhase } from "../../db/file-attempt";
import { activitySetRevision } from "../../db/gallery-set";
import type { JobCredentialScope } from "../../db/image-job-store";
import type { Installation } from "../../db/installation";
import type { UploadProgressMap } from "../file-edit/upload-progress";
import type { JobSummary } from "../jobs/summary";

// `uploaded` follows each receipt: the job submits only once no file is left to upload.
const uploadPhase = (phase: FilePhase, unsent: number): UploadPhase | undefined =>
	phase === "waiting" || phase === "claimed"
		? "queued"
		: phase === "uploading" || (phase === "uploaded" && unsent > 0)
			? "uploading"
			: phase === "uploaded" || phase === "editing"
				? "submitting"
				: undefined;
const idle = {
	position: null,
	sent: null,
	total: null,
	attempt: null,
	wait: null,
	waitUntil: null,
	confirming: null,
} as const;

/**
 * This installation's active work for `GET /activity`: the progress map for files in flight and
 * a bounded read of the jobs. A waiting Save counts only if AutoSave's `readability` check
 * passes. It never reads Gallery lists or history, and writes nothing.
 */
export function createActivity(
	db: Installation,
	progress: Pick<UploadProgressMap, "read">,
	readability: () => Promise<(job: JobCredentialScope) => boolean>,
	now = Date.now,
) {
	return {
		/** Jobs reads its own active uploads when older groups fill the Activity strip. */
		uploadFor(job: JobSummary): UploadActivity | undefined {
			if (!job.file || !job.filePhase) return;
			const entry = progress.read(job.id);
			if (!entry) return;
			const next = job.file.slots.find(
				({ outcome }) => outcome === "unsent" || outcome === "uploading" || outcome === "retrying",
			);
			if (next?.position !== entry.position || (!entry.wait && next.outcome !== "uploading"))
				return;
			const phase = uploadPhase(job.filePhase, 1);
			if (!phase || phase === "submitting") return;
			return {
				job: job.id,
				provider: job.provider,
				kind: job.video ? "video" : "image",
				name: job.modelDisplay.name,
				since: job.updatedAt,
				files: job.file.slots.length,
				ahead: job.ahead ?? null,
				phase,
				...entry,
			};
		},
		async read(): Promise<Activity> {
			const rows = await activityRows(db, now(), recentWindowMs, activityLimit, readability);
			const items: ActivityItem[] = [];
			const dispatches = new Map<string, DispatchActivity>();
			for (const row of rows.items) {
				const base = {
					job: row.id,
					provider: row.provider,
					kind: row.video ? "video" : "image",
					name: modelName(row),
					since: row.time,
				} as const;
				const phase: JobPhase =
					row.state === "submitting"
						? "submitting"
						: row.state === "completed"
							? "saving"
							: "tracking";
				if (row.batch_id && row.requests !== null) {
					let dispatch = dispatches.get(row.batch_id);
					if (!dispatch) {
						dispatch = {
							dispatch: row.batch_id,
							requests: row.requests,
							since: row.started,
							provider: base.provider,
							name: base.name,
							members: [],
						};
						dispatches.set(row.batch_id, dispatch);
						items.push(dispatch);
					}
					if (row.slot !== null && row.attempt !== null)
						dispatch.members.push({
							job: base.job,
							since: base.since,
							phase,
							position: row.slot,
							attempt: row.attempt,
						});
					continue;
				}
				const upload =
					row.state === "submitting" && row.phase ? uploadPhase(row.phase, row.unsent) : undefined;
				if (!upload) {
					const progress = row.progress;
					items.push({
						...base,
						phase,
						...(row.files > 0 && { hasUploads: true }),
						...(phase === "tracking" &&
							progress !== null &&
							progress >= 0 &&
							progress <= 100 && { progress }),
					});
					continue;
				}
				// A wait can start before the send marker. A byte figure needs that marker, and
				// either entry must belong to the eligible file, even between two file receipts.
				const entry = upload === "submitting" ? undefined : progress.read(row.id);
				const file = entry?.position === (entry?.wait ? row.next : row.sending) ? entry : undefined;
				items.push({
					...base,
					phase: upload,
					files: row.files,
					ahead: row.ahead,
					...(file ?? idle),
				});
			}
			const recent = rows.recent.map((row): RecentActivity => {
				const details = { time: row.time, name: modelName(row) };
				if (row.phase === "stopped") return { ...details, phase: row.phase, dispatch: row.id };
				const base = {
					...details,
					job: row.id,
					phase: row.phase,
					...(row.save_failure && { saveFailure: row.save_failure }),
					...(row.set_attempt !== null && { setRevision: activitySetRevision(row.set_attempt) }),
				};
				return row.batch_id && row.slot !== null && row.attempt !== null
					? { ...base, dispatch: row.batch_id, position: row.slot, attempt: row.attempt }
					: base;
			});
			const total = rows.total;
			return { items, overflow: Math.max(0, total - items.length), recent };
		},
	};
}
export type ActivityReader = ReturnType<typeof createActivity>;
