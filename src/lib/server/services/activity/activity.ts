import {
	type Activity,
	type ActivityItem,
	activityLimit,
	recentWindowMs,
	type UploadPhase,
} from "../../../shared/activity/activity";
import { modelName } from "../../../shared/media-catalog/model-name";
import { activityRows } from "../../db/activity-store";
import type { FilePhase } from "../../db/file-attempt";
import type { JobCredentialScope } from "../../db/image-job-store";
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
		async read(): Promise<Activity> {
			const rows = await activityRows(db, now(), recentWindowMs, activityLimit, readability);
			const items: ActivityItem[] = rows.items.map((row) => {
				const base = {
					job: row.id,
					provider: row.provider,
					kind: row.video ? "video" : "image",
					name: modelName(row),
					since: row.time,
				} as const;
				const upload =
					row.state === "submitting" && row.phase ? uploadPhase(row.phase, row.unsent) : undefined;
				if (!upload)
					return {
						...base,
						phase:
							row.state === "submitting"
								? "submitting"
								: row.state === "completed"
									? "saving"
									: "tracking",
					};
				// The map may still hold the previous file until the next one's transfer reports.
				const entry = row.phase === "uploading" ? progress.read(row.id) : undefined;
				const file = entry?.position === row.current ? entry : undefined;
				return {
					...base,
					phase: upload,
					files: row.files,
					ahead: null,
					...(file ?? idle),
				};
			});
			const recent = rows.recent.map(({ id, phase, time }) => ({ job: id, phase, time }));
			const total = rows.total;
			return { items, overflow: Math.max(0, total - items.length), recent };
		},
	};
}
export type ActivityReader = ReturnType<typeof createActivity>;
