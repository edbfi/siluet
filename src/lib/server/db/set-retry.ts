import { type SQL, sql } from "drizzle-orm";
import { poyoResultWindowMs } from "../services/jobs/result-window";

// Keep in step with linksExpireAt (covered by Retry missing positions tests).
export const linksEnd = sql`COALESCE(image_job.expires_at, CASE WHEN image_job.provider='poyo'
	THEN COALESCE(image_job.submission_recorded_at,image_job.created_at)+${poyoResultWindowMs} END)`;
export const liveLinks = (now: number) => sql`(${linksEnd} IS NULL OR ${linksEnd}>${now})`;

/** A contract beyond the SQL JSON depth limit can still carry a delivery marker.
 * Only a missing contract or a readable one without the marker rules it out. */
export const originalClaimSql = sql`(image_job.binding GLOB 'original-*'
	OR CASE WHEN image_job.contract IS NULL THEN 0
		WHEN json_valid(image_job.contract) THEN json_type(image_job.contract,'$.delivery') IS NOT NULL
		ELSE 1 END)`;

/** The unavailable position must still belong to the exact saved revision the owner asked for. */
export const missingPositions = (revision?: string | SQL) =>
	sql`image_job.state='completed' AND NOT ${originalClaimSql}
		AND image_job.save_hold IS NULL AND image_job.save_due IS NULL
		AND json_type(image_job.save_outcome,'$.captureSet') IS NULL
		AND EXISTS (SELECT 1 FROM gallery_image g JOIN gallery_member m
			ON m.job_id=g.job_id AND m.set_attempt=g.set_attempt
			WHERE g.job_id=image_job.id AND g.state='saved' AND m.state='unavailable'
			${revision === undefined ? sql.empty() : sql`AND g.set_attempt=${revision}`})`;
