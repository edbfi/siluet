import { sql } from "drizzle-orm";
import type { ProviderId } from "../../shared/providers/connections";
import type { FilePhase } from "./file-attempt";
import type { InstallationTransaction } from "./installation";

/** A waiting row's older waiting entries plus the provider's current upload, if any. */
export async function waitingUploadCounts(tx: Pick<InstallationTransaction, "all">) {
	const rows = await tx.all<{ id: string; provider: ProviderId; file_phase: FilePhase }>(sql`
		SELECT id, provider, file_phase FROM image_job
		WHERE file_dispatch_place=1 AND state='submitting' AND (
			file_phase IN ('waiting','claimed','uploading')
			OR (file_phase='uploaded' AND EXISTS(SELECT 1 FROM file_slot
				WHERE job_id=image_job.id AND outcome='unsent'))
		) ORDER BY (file_phase='waiting'), created_at, rowid`);
	const ahead = new Map<string, number>();
	const providers = { poyo: 0, toapis: 0 };
	for (const { id, provider, file_phase } of rows) {
		if (file_phase === "waiting") ahead.set(id, providers[provider]);
		providers[provider]++;
	}
	return ahead;
}
