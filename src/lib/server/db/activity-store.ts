import { sql } from "drizzle-orm";
import type { ProviderId } from "../../shared/providers/connections";
import type { FilePhase } from "./file-attempt";
import { type JobState, pollDeadlineSql, unpausedSql, videoJobSql } from "./image-job-store";
import type { Installation } from "./installation";
import { cycleOpenSql } from "./status-cycle";

/**
 * Work still running for an `image_job` row: its submission, automatic status reads as the
 * status reader selects them, or a claimed save. A paused, resting or manual job is not active.
 */
const active = (now: number) => sql`(image_job.state='submitting'
	OR (image_job.state IN ('waiting','running') AND ${unpausedSql} AND ${cycleOpenSql(pollDeadlineSql, now)})
	OR (image_job.state='completed' AND image_job.save_attempt IS NOT NULL))`;
/** When a job left active work: a save's own time, else its last state change. */
const endedAt = sql.raw(
	"CASE WHEN g.state='saved' THEN g.saved_at ELSE COALESCE(image_job.updated_at, image_job.created_at) END",
);

type ActivityRow = {
	part: "active" | "recent";
	id: string;
	provider: ProviderId;
	model: string;
	operation: string | null;
	state: JobState;
	/** The file phase of an active row; how a recent row ended. */
	phase: FilePhase | "saved" | "completed" | "failed" | null;
	video: 0 | 1;
	time: number;
	files: number;
	/** File slots of an active row not yet uploaded. */
	unsent: number;
	total: number;
};

/**
 * One read for `/activity`: the oldest `limit` active jobs with the total active count, and the
 * `limit` latest endings in the `windowMs` before `now`. A save hold, including a Gallery removal,
 * records no time of its own, so it is not an ending here. It selects no prompt, link, key or
 * provider text, and writes nothing.
 */
export function activityRows({ use }: Installation, now: number, windowMs: number, limit: number) {
	return use((db) =>
		db.all<ActivityRow>(sql`SELECT * FROM (
				SELECT 'active' AS part, image_job.id, image_job.provider, image_job.model,
					image_job.operation, image_job.state, image_job.file_phase AS phase, ${videoJobSql} AS video,
					COALESCE(image_job.updated_at, image_job.created_at) AS time,
					(SELECT COUNT(*) FROM file_slot s WHERE s.job_id=image_job.id) AS files,
					(SELECT COUNT(*) FROM file_slot s WHERE s.job_id=image_job.id
						AND s.outcome IN ('unsent','uploading')) AS unsent,
					(SELECT COUNT(*) FROM image_job WHERE ${active(now)}) AS total
				FROM image_job WHERE ${active(now)}
				ORDER BY image_job.created_at, image_job.id LIMIT ${limit})
			UNION ALL
			SELECT * FROM (
				SELECT 'recent' AS part, image_job.id, image_job.provider, image_job.model,
					image_job.operation, image_job.state,
					CASE WHEN g.state='saved' THEN 'saved' WHEN image_job.state='completed' THEN 'completed'
						ELSE 'failed' END AS phase,
					0 AS video, ${endedAt} AS time, 0 AS files, 0 AS unsent, 0 AS total
				FROM image_job LEFT JOIN gallery_image g ON g.job_id=image_job.id
				WHERE (image_job.state IN ('failed','rejected','unknown')
						OR (image_job.state='completed' AND image_job.save_attempt IS NULL
							AND image_job.save_hold IS NULL))
					AND ${endedAt}>${now - windowMs}
				ORDER BY time DESC, image_job.id LIMIT ${limit})`),
	);
}
