import { sql } from "drizzle-orm";
import { type FileSlotRow, readFileSlots } from "../../db/file-attempt";
import { waitingUploadCounts } from "../../db/file-line-position";
import { readJobHistory } from "../../db/image-batch-store";
import type { ImageJob, JobCredentialScope } from "../../db/image-job-store";
import type { InstallationTransaction, StudioDatabase } from "../../db/installation";
import { savedSets } from "./set-summary";
import { type GalleryState, summarizeJob } from "./summary";

export type Snapshot = {
	jobs: ImageJob[];
	slots: FileSlotRow[];
	ahead?: ReadonlyMap<string, number>;
};
export type Readable = (job: JobCredentialScope) => boolean;
export async function selectedJobs(
	tx: Pick<InstallationTransaction, "all" | "get">,
	ids: string[],
	readable: Readable,
	now: number,
) {
	if (!ids.length) return [];
	const jobs = await readJobHistory(tx, ids);
	return summarizeSnapshot(
		tx,
		{
			jobs,
			slots: await readFileSlots(tx, jobs),
			ahead: jobs.some((j) => j.file_phase === "waiting")
				? await waitingUploadCounts(tx)
				: undefined,
		},
		readable,
		now,
	);
}

/** Limit Gallery lookup to this page, with the same set revision and layer
 * counts as single-job history. A publication cannot change between reads. */
export async function summarizeSnapshot(
	db: Pick<StudioDatabase, "all">,
	{ jobs: rows, slots: slotRows, ahead }: Snapshot,
	readable: Readable,
	now: number,
) {
	if (!rows.length) return [];
	const ids = rows.map((job) => job.id);

	const entries = await db.all<{
		job_id: string;
		state: Exclude<GalleryState, null>;
		delivered: number | null;
	}>(sql`
 SELECT job_id,CASE WHEN state='unavailable' AND (set_attempt IS NOT NULL OR EXISTS (SELECT 1 FROM gallery_positioned p WHERE p.job_id=gallery_image.job_id))
 THEN 'unavailable-set' ELSE state END AS state,
 (SELECT p.delivered FROM gallery_positioned p WHERE p.job_id=gallery_image.job_id) AS delivered
 FROM json_each(${JSON.stringify(ids)}) AS selected CROSS JOIN gallery_image WHERE gallery_image.job_id=CAST(selected.value AS TEXT)`);
	const gallery = new Map(entries.map((row) => [row.job_id, row.state]));
	const layers = new Map(
		entries.map((row) => [row.job_id, row.delivered === null ? undefined : row.delivered - 1]),
	);
	const sets = await savedSets(db, ids);
	const slots = Map.groupBy(slotRows, (slot) => slot.job_id);
	return rows.map((job) => {
		const set = sets.get(job.id);
		const summary = summarizeJob(
			job,
			readable(job),
			now,
			gallery.get(job.id) ?? null,
			slots.get(job.id)?.map(({ job_id: _, ...slot }) => slot),
			set?.summary,
			set?.revision,
			layers.get(job.id),
		);
		const position = ahead?.get(job.id);
		if (position !== undefined) summary.ahead = position;
		return summary;
	});
}
