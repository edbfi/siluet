import {
	type Activity,
	type ActivityItem,
	activityLimit,
	type RecentPhase,
	recentWindowMs,
	type UploadPhase,
} from "../../../shared/activity/activity";
import { modelName } from "../../../shared/media-catalog/model-name";
import { activityRows } from "../../db/activity-store";
import type { FilePhase } from "../../db/file-attempt";
import type { Installation } from "../../db/installation";
import type { UploadProgressMap } from "../file-edit/upload-progress";

// `uploaded` follows each receipt: the job submits only once no file is left to upload.
const uploadPhase = (phase: FilePhase, unsent: number): UploadPhase | undefined =>
	phase === "claimed"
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
 * one bounded read of the jobs. It never reads Gallery lists or history, and writes nothing.
 */
export function createActivity(
	db: Installation,
	progress: Pick<UploadProgressMap, "read">,
	now = Date.now,
) {
	return {
		async read(): Promise<Activity> {
			const rows = await activityRows(db, now(), recentWindowMs, activityLimit);
			const items: ActivityItem[] = [];
			const recent: Activity["recent"] = [];
			let total = 0;
			for (const row of rows) {
				if (row.part === "recent") {
					recent.push({ job: row.id, phase: row.phase as RecentPhase, time: row.time });
					continue;
				}
				total = row.total;
				const base = {
					job: row.id,
					provider: row.provider,
					kind: row.video ? "video" : "image",
					name: modelName(row),
					since: row.time,
				} as const;
				const upload =
					row.state === "submitting" && row.phase
						? uploadPhase(row.phase as FilePhase, row.unsent)
						: undefined;
				if (upload) {
					// Between files the last entry still shows its receipt pending: only an upload in flight reads it.
					const file = row.phase === "uploading" ? progress.read(row.id) : undefined;
					items.push({
						...base,
						phase: upload,
						files: row.files,
						ahead: null,
						...(file ?? idle),
					});
				} else
					items.push({
						...base,
						phase:
							row.state === "submitting"
								? "submitting"
								: row.state === "completed"
									? "saving"
									: "tracking",
					});
			}
			return { items, overflow: Math.max(0, total - items.length), recent };
		},
	};
}
export type ActivityReader = ReturnType<typeof createActivity>;
