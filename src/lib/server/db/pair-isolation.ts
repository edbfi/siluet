import { sql } from "drizzle-orm";
import type { InstallationTransaction } from "./installation";

// An ordinary Save or Gallery record contradicts pair ownership, even if its
// cover is gone. Freeze pair recovery but keep counting disputed files and charges.
export const isolatedPairSql = sql`(image_job.save_claimed_at IS NULL AND image_job.save_tries=0
 AND image_job.save_due IS NULL AND image_job.save_attempt IS NULL
 AND NOT EXISTS (SELECT 1 FROM gallery_original WHERE job_id=image_job.id AND position>2)
 AND NOT EXISTS (SELECT 1 FROM gallery_image WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_member WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_layer_member WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_positioned WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_missing_retry WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_staging WHERE job_id=image_job.id AND media_position=0))`;

// Without an intent only first-completion rows may participate.
export const initialPairSql = sql`NOT EXISTS (SELECT 1 FROM gallery_pair_member
 WHERE job_id=image_job.id AND (generation IS NOT 1 OR cause IS NOT 'completion'))`;

export async function isolatedPair(db: Pick<InstallationTransaction, "get">, id: string) {
	return !!(await db.get(sql`SELECT 1 FROM image_job WHERE id=${id} AND ${isolatedPairSql}`));
}
