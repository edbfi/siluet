import { sql } from "drizzle-orm";
import type { ProviderId } from "../../shared/providers/connections";
import type { FilePhase } from "./file-attempt";
import {
	currentCredential,
	type JobState,
	pollDeadlineSql,
	unpausedSql,
	videoJobSql,
} from "./image-job-store";
import type { Installation } from "./installation";
import { cycleOpenSql } from "./status-cycle";

/**
 * Jobs that may be active, as the `image_job_activity` index holds them: a submission, a tracked
 * job, or a completed job whose Save is pending, claimed or in backoff. The index keeps the poll
 * off the finished history.
 */
const candidate = sql.raw(`(image_job.state IN ('submitting','waiting','running')
	OR (image_job.state='completed' AND image_job.save_hold IS NULL
		AND (image_job.save_due IS NOT NULL OR image_job.save_attempt IS NOT NULL)))`);
/**
 * Of the candidates, a paused, resting or manual tracked job is not active. Neither is an
 * unclaimed Save that AutoSave skips: its reads are paused or its key is no longer current, and
 * its links have not expired.
 */
const active = (now: number) => sql`${candidate} AND (image_job.state NOT IN ('waiting','running')
	OR (${unpausedSql} AND ${cycleOpenSql(pollDeadlineSql, now)}))
	AND (image_job.state<>'completed' OR image_job.save_attempt IS NOT NULL
		OR (image_job.expires_at IS NOT NULL AND image_job.expires_at<=${now})
		OR (${unpausedSql} AND ${currentCredential}))`;
/**
 * When the job entered its phase. A due-less Save claim is Retry missing positions, which records
 * no time so that one publishing nothing leaves the set's ending as it was: it starts now.
 */
const since = (now: number) => sql`CASE
	WHEN image_job.state='completed' AND image_job.save_due IS NULL AND image_job.save_attempt IS NOT NULL
		THEN ${now}
	ELSE COALESCE(image_job.phase_changed_at, image_job.created_at) END`;
/**
 * A job that ended its active work: refused or lost, or completed with Save settled. A Gallery
 * removal is no ending; another hold is Save's failure.
 */
const ended = sql.raw(`(image_job.state IN ('failed','rejected','unknown')
	OR (image_job.state='completed' AND image_job.save_due IS NULL AND image_job.save_attempt IS NULL
		AND (image_job.save_hold IS NULL OR image_job.save_hold<>'removed')))`);

type Job = {
	id: string;
	provider: ProviderId;
	model: string;
	operation: string | null;
	state: JobState;
	video: 0 | 1;
	/** When the job entered its current phase. */
	time: number;
};
type ActiveRow = Job & { phase: FilePhase | null };
type SlotCount = {
	job_id: string;
	files: number;
	/** File slots not yet uploaded. */
	unsent: number;
	/** The slot in flight, if any. */
	current: number | null;
};
type RecentRow = { id: string; phase: "saved" | "completed" | "failed"; time: number };

/**
 * One read for `/activity`: the oldest `limit` active jobs with the total active count, and the
 * `limit` latest endings in the `windowMs` before `now`. Each part reads its own index, and file
 * slots are counted only for the jobs returned. It selects no prompt, link, key or provider text,
 * and writes nothing.
 */
export function activityRows({ use }: Installation, now: number, windowMs: number, limit: number) {
	return use(async (db) => {
		// The planner keeps the partial index only when told to, for the count as for the list.
		const items = await db.all<ActiveRow>(sql`SELECT image_job.id, image_job.provider,
				image_job.model, image_job.operation, image_job.state, image_job.file_phase AS phase,
				${videoJobSql} AS video, ${since(now)} AS time
			FROM image_job INDEXED BY image_job_activity WHERE ${active(now)}
			ORDER BY image_job.created_at, image_job.id LIMIT ${limit}`);
		const total =
			items.length < limit
				? items.length
				: ((
						await db.get<{ total: number }>(
							sql`SELECT COUNT(*) AS total FROM image_job INDEXED BY image_job_activity WHERE ${active(now)}`,
						)
					)?.total ?? items.length);
		const files = items.filter((item) => item.phase).map((item) => sql`${item.id}`);
		const slots = files.length
			? await db.all<SlotCount>(sql`SELECT job_id, COUNT(*) AS files,
					TOTAL(outcome IN ('unsent','uploading')) AS unsent,
					MAX(CASE WHEN outcome='uploading' THEN position END) AS current
				FROM file_slot WHERE job_id IN (${sql.join(files, sql`,`)}) GROUP BY job_id`)
			: [];
		const recent = await db.all<RecentRow>(sql`SELECT image_job.id,
				CASE WHEN image_job.state<>'completed' OR image_job.save_hold IS NOT NULL THEN 'failed'
					WHEN (SELECT g.state FROM gallery_image g WHERE g.job_id=image_job.id)='saved' THEN 'saved'
					ELSE 'completed' END AS phase,
				image_job.phase_changed_at AS time
			FROM image_job WHERE image_job.phase_changed_at>${now - windowMs} AND ${ended}
			ORDER BY image_job.phase_changed_at DESC, image_job.id LIMIT ${limit}`);
		const counts = new Map(slots.map((slot) => [slot.job_id, slot]));
		return {
			items: items.map((item) => ({
				...item,
				files: counts.get(item.id)?.files ?? 0,
				unsent: counts.get(item.id)?.unsent ?? 0,
				current: counts.get(item.id)?.current ?? null,
			})),
			total,
			recent,
		};
	});
}
