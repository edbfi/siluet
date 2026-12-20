import { type SQL, sql } from "drizzle-orm";
import { ordinaryCapture, type originalRecords } from "./gallery-original";
import type { Installation } from "./installation";
import { originalWorkEnabled, pairMarkerPresent } from "./set-retry";

type Original = NonNullable<Awaited<ReturnType<ReturnType<typeof originalRecords>["get"]>>>;
type Summary = Pick<
	Original,
	"position" | "revision" | "kind" | "size" | "reason" | "available"
> & { jobId: string; classification: Original["classification"] | "unavailable" };

/** Local verification continues after a transfer releases its claim, including
 * a replacement that is still private until its checks pass. */
export const verifyingOriginal = (id: SQL) =>
	sql`EXISTS(SELECT 1 FROM gallery_original WHERE job_id=${id} AND available=1 AND classification='pending')`;

/** One Jobs page, without private paths, digests, replacement candidates or file reads. */
export async function originalSummaries({ use }: Installation, ids: readonly string[]) {
	if (!ids.length) return [];
	const rows = await use((db) =>
		db.all<Summary>(sql`SELECT o.job_id AS jobId, o.position, o.revision, o.kind, o.size,
		CASE WHEN o.classification='pending' AND NOT ${originalWorkEnabled}
			THEN 'unavailable' ELSE o.classification END AS classification, o.reason, o.available
		FROM gallery_original o JOIN image_job ON image_job.id=o.job_id
		WHERE o.candidate=0 AND NOT ${pairMarkerPresent} AND o.job_id IN (${sql.join(
			ids.map((id) => sql`${id}`),
			sql`,`,
		)}) ORDER BY o.job_id, o.position`),
	);
	return rows.map((row) => ({ ...row, available: Boolean(row.available) }));
}

/** Serialize the short publication step with Remove and replacement promotion. */
export function deliverCurrent<T>({ use }: Installation, row: Original, publish: () => Promise<T>) {
	return use(async (db) => {
		const current = await db.get(sql`SELECT 1 FROM gallery_original WHERE job_id=${row.job_id}
			AND position=${row.position} AND revision=${row.revision} AND candidate=0 AND available=1
			AND ${ordinaryCapture}`);
		return current ? publish() : null;
	});
}
