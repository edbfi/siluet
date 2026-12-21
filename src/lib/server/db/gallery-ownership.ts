import { type SQL, sql } from "drizzle-orm";
import type { InstallationTransaction } from "./installation";
import { pairMarkerPresent } from "./set-retry";

// Pass a bound ID or a qualified outer column. A legacy Gallery row can
// stand alone, but a surviving member still owns its ID without a parent.
export const ordinaryGallery = (id: SQL) => sql`COALESCE(
	(SELECT NOT ${pairMarkerPresent} FROM image_job WHERE image_job.id=${id}),
	NOT EXISTS (SELECT 1 FROM gallery_pair_member WHERE job_id=${id}) AND NOT EXISTS (SELECT 1 FROM gallery_staging WHERE job_id=${id} AND media_position>0))`;

export function ordinaryOwner(tx: Pick<InstallationTransaction, "get">, id: string) {
	return tx.get(sql`SELECT 1 WHERE ${ordinaryGallery(sql`${id}`)}`);
}

// Startup also sweeps files with no Gallery row. Collect all protected names
// under the same lock, including references that outlived their parent.
export function pairOwners(tx: InstallationTransaction) {
	return tx.all<{
		id: string;
		attempt: string | null;
	}>(sql`SELECT id,save_attempt AS attempt FROM image_job WHERE ${pairMarkerPresent}
 UNION ALL SELECT job_id,NULL FROM gallery_pair_member
 UNION ALL SELECT job_id,NULL FROM gallery_staging WHERE media_position>0`);
}
