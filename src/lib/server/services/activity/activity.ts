import {
	type Activity,
	type ActivityFile,
	type ActivityItem,
	activityLimit,
	type DispatchActivity,
	type DraftActivity,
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
import type { PairActivity } from "../jobs/pair-facts";
import type { JobSummary } from "../jobs/summary";
import { uploadRole } from "../queue/contract";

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

// A grant owner can send only its immutable numbered assignment for this
// position. A late byte count must also match its durable attempt marker.
function copyProgress(
	entry: ActivityFile | undefined,
	copy: { file: number; outcome: string; attempts: number },
) {
	if (!entry || entry.position !== copy.file) return;
	if (entry.wait)
		return copy.outcome !== "uploading" && entry.attempt === copy.attempts + 1 ? entry : undefined;
	return copy.outcome === "uploading" && entry.attempt === copy.attempts ? entry : undefined;
}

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
	pairs?: (since: number) => Promise<PairActivity | undefined>,
) {
	return {
		/** Jobs reads its own active uploads when older groups fill the Activity strip. */
		uploadFor(job: JobSummary): UploadActivity | undefined {
			if (!job.file || !job.filePhase) return;
			if (job.state !== "submitting") return;
			const grant = job.file.slots.find(
				({ assignment: c }) => c?.grantedTo && c.settledAt === null,
			);
			const assigned = grant?.assignment;
			if (!assigned && job.file.slots.some((slot) => slot.assignment)) return;
			const entry = assigned?.grantedTo
				? copyProgress(progress.read(assigned.grantedTo), assigned)
				: progress.read(job.id);
			if (!entry) return;
			const next =
				grant ??
				job.file.slots.find(
					({ outcome }) =>
						outcome === "unsent" || outcome === "uploading" || outcome === "retrying",
				);
			if (next?.position !== entry.position || (!entry.wait && next.outcome !== "uploading"))
				return;
			const phase = grant ? "uploading" : uploadPhase(job.filePhase, 1);
			if (!phase || phase === "submitting") return;
			return {
				job: job.id,
				provider: job.provider,
				kind: job.video ? "video" : "image",
				name: job.modelDisplay.name,
				since: assigned?.grantedAt ?? job.updatedAt,
				files: job.file.slots.length,
				...(job.file.sources && "elementViews" in job.file.sources && { role: next.label }),
				ahead: job.ahead ?? null,
				...(assigned && { file: assigned.file, copy: assigned.copy }),
				phase,
				...entry,
			};
		},
		async read(): Promise<Activity> {
			const at = now();
			const rows = await activityRows(
				db,
				at,
				recentWindowMs,
				activityLimit,
				readability,
				await pairs?.(at - recentWindowMs),
			);
			const items: ActivityItem[] = [];
			const dispatches = new Map<string, DispatchActivity>();
			const drafts = new Map<string, DraftActivity>();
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
				if (row.draft && row.member !== null) {
					const { draft, transfer } = row;
					const memberPhase =
						row.state !== "submitting"
							? phase
							: row.phase === "waiting"
								? "queued"
								: row.phase === "claimed" || row.phase === "uploading" || row.phase === "uploaded"
									? "uploading"
									: "submitting";
					let group = drafts.get(draft);
					if (!group) {
						const current = transfer?.granted_to
							? copyProgress(progress.read(transfer.granted_to), transfer)
							: undefined;
						const upload = transfer
							? {
									phase: transfer.granted_to ? ("uploading" as const) : ("queued" as const),
									files: row.files,
									copy: transfer.copy,
									ahead: transfer.ahead,
									...(current ?? idle),
									file: transfer.file,
									...uploadRole(row.contract, transfer.file, row.file_references, row.operation),
									since: transfer.granted_at ?? transfer.created_at,
								}
							: { phase, ...(row.files > 0 && { hasUploads: true as const }) };
						group = {
							...base,
							...upload,
							batch: draft,
							href: row.multiple
								? `/jobs/batch/${encodeURIComponent(draft)}`
								: `/jobs/${encodeURIComponent(row.id)}`,
							counts: {
								queued: row.queued ?? 0,
								uploading: row.uploading ?? 0,
								submitting: row.submitting ?? 0,
								tracking: row.tracking,
								saving: row.saving,
							},
							members: [],
						};
						drafts.set(draft, group);
						items.push(group);
					}
					if (row.state !== "rejected" && row.state !== "unknown")
						group.members.push({
							job: row.id,
							since: row.time,
							position: row.member,
							phase: memberPhase,
							...(phase === "tracking" &&
								row.progress !== null &&
								row.progress >= 0 &&
								row.progress <= 100 && { progress: row.progress }),
						});
					continue;
				}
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
					...(file && uploadRole(row.contract, file.position, row.file_references, row.operation)),
				});
			}
			const recent = rows.recent.map((row): RecentActivity => {
				const details = { time: row.time, name: modelName(row) };
				if (row.phase === "stopped") return { ...details, phase: row.phase, dispatch: row.id };
				const base = {
					...details,
					job: row.id,
					phase: row.phase,
					...(row.draft &&
						row.member !== null && {
							batch: row.draft,
							member: row.member,
							href: row.multiple
								? `/jobs/batch/${encodeURIComponent(row.draft)}`
								: `/jobs/${encodeURIComponent(row.id)}`,
						}),
					...(row.save_failure && { saveFailure: row.save_failure }),
					...(row.set_attempt !== null && { setRevision: activitySetRevision(row.set_attempt) }),
				};
				return row.batch_id && row.slot !== null && row.attempt !== null
					? { ...base, dispatch: row.batch_id, position: row.slot, attempt: row.attempt }
					: base;
			});
			const total = rows.total;
			return {
				items,
				overflow: Math.max(0, total - items.length),
				recent,
				...(rows.recentUploads.length && { recentUploads: rows.recentUploads }),
			};
		},
	};
}
export type ActivityReader = ReturnType<typeof createActivity>;
