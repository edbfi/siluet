import { type SQL, sql } from "drizzle-orm";
import { isSharedOriginal } from "../services/queue/review-signature";
import type { originalRecords } from "./gallery-original";
import type { Installation } from "./installation";

type Original = NonNullable<Awaited<ReturnType<ReturnType<typeof originalRecords>["get"]>>>;
type Summary = Pick<
	Original,
	"position" | "revision" | "kind" | "size" | "classification" | "reason" | "available"
> & { jobId: string };

/** Local verification continues after a transfer releases its claim, including
 * a replacement that is still private until its checks pass. */
export const verifyingOriginal = (id: SQL) =>
	sql`EXISTS(SELECT 1 FROM gallery_original WHERE job_id=${id} AND available=1 AND classification='pending')`;

/** One Jobs page, without private paths, digests, replacement candidates or file reads. */
export async function originalSummaries(
	{ use }: Installation,
	ids: readonly string[],
	testOnlySharedOriginals = false,
) {
	if (!ids.length) return [];
	const rows = await use((db) =>
		db.all<Summary>(sql`SELECT job_id AS jobId, position, revision, kind, size,
		classification, reason, available FROM gallery_original WHERE candidate=0
		AND job_id IN (${sql.join(
			ids.map((id) => sql`${id}`),
			sql`,`,
		)}) ORDER BY job_id, position`),
	);
	return rows.map((row) => ({
		...row,
		available: Boolean(row.available),
		// A closed fixture can still export the original. Only its preview is held.
		classification:
			row.classification === "pending" && !testOnlySharedOriginals && isSharedOriginal(row.jobId)
				? ("unavailable" as const)
				: row.classification,
	}));
}

/** Serialize the short publication step with Remove and replacement promotion. */
export function deliverCurrent<T>({ use }: Installation, row: Original, publish: () => Promise<T>) {
	return use(async (db) => {
		const current = await db.get(sql`SELECT 1 FROM gallery_original WHERE job_id=${row.job_id}
			AND position=${row.position} AND revision=${row.revision} AND candidate=0 AND available=1`);
		return current ? publish() : null;
	});
}
