import { sql } from "drizzle-orm";
import type { ProviderId } from "../../shared/providers/connections";
import type { DraftCopy } from "./draft-batch";
import type { InstallationTransaction } from "./installation";

type Transfer = Pick<
	DraftCopy,
	"file" | "copy" | "outcome" | "granted_to" | "attempts" | "granted_at"
>;
export async function waitingUploadCounts(tx: Pick<InstallationTransaction, "all">) {
	return (await uploadLine(tx)).ahead;
}

/** An outstanding numbered copy owns one FIFO position even if its reserver
 * left. A waiter observing the current grant is not waiting for a free slot.
 * Start from partial indexes, never the history of a shared copy. */
export async function uploadLine(tx: Pick<InstallationTransaction, "all">) {
	const rows = await tx.all<
		Transfer & {
			id: string;
			provider: ProviderId;
			created_at: number;
			waiting: number;
			batch: string | null;
		}
	>(sql`
 SELECT id,provider,file_phase='waiting' AS waiting,NULL AS batch,0 AS file,0 AS copy,created_at,rowid AS ordinal, NULL AS outcome, NULL AS granted_to,0 AS attempts,NULL AS granted_at
 FROM image_job INDEXED BY image_job_file_dispatch
 WHERE file_dispatch_place=1 AND state='submitting' AND (
 file_phase IN ('waiting','claimed','uploading')
 OR (file_phase='uploaded' AND EXISTS(SELECT 1 FROM file_slot
 WHERE job_id=image_job.id AND outcome='unsent')))
 UNION ALL
 SELECT j.id,j.provider,1,c.batch_id,c.file,c.copy,j.created_at,j.rowid,c.outcome,c.granted_to,c.attempts,c.granted_at
 FROM draft_copy c INDEXED BY draft_reservations CROSS JOIN image_job j
 WHERE c.outcome='reserved' AND j.id=c.reserved_by
 UNION ALL
 SELECT j.id,j.provider,0,c.batch_id,c.file,c.copy,j.created_at,j.rowid,c.outcome,c.granted_to,c.attempts,c.granted_at
 FROM draft_copy c INDEXED BY draft_grants CROSS JOIN image_job j
 WHERE c.outcome IN ('granted','uploading','retrying') AND j.id=c.granted_to
 ORDER BY waiting,created_at,ordinal,file`);
	const byBatch = new Map<string, Transfer & { ahead: number | null; created_at: number }>();
	const ahead = new Map<string, number>();
	const providers = { poyo: 0, toapis: 0 };
	const places = new Map<string, number>();
	const identity = (batch: string, file: number, copy: number) =>
		JSON.stringify([batch, file, copy]);
	for (const row of rows) {
		const { id, provider, waiting, batch, file, copy } = row;
		const position = providers[provider]++;
		if (batch) {
			places.set(identity(batch, file, copy), waiting ? position : -1);
			if (!byBatch.has(batch)) byBatch.set(batch, { ...row, ahead: waiting ? position : null });
		} else if (waiting) ahead.set(id, position);
	}
	if (places.size) {
		const slots = await tx.all<{ id: string; batch: string; file: number; copy: number }>(sql`
 SELECT j.id,m.batch_id AS batch,s.file,s.copy FROM draft_member m INDEXED BY draft_live
 CROSS JOIN image_job j CROSS JOIN draft_slot s
 WHERE m.live=1 AND j.id=m.job_id AND j.state='submitting' AND j.file_phase='waiting'
 AND s.batch_id=m.batch_id AND s.member=m.position AND s.position IS s.file`);
		for (const { id, batch, file, copy } of slots) {
			const position = places.get(identity(batch, file, copy));
			if (position !== undefined) ahead.set(id, Math.min(position, ahead.get(id) ?? Infinity));
		}
		for (const [id, n] of ahead) if (n < 0) ahead.delete(id);
	}
	return { byBatch, ahead };
}
