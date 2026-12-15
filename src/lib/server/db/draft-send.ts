import { sql } from "drizzle-orm";
import { authenticSeedreamClaim } from "../services/queue/contracts/seedream-claim";
import { isProductionSeedream } from "../services/queue/review-signature";
import { releaseDraftMember } from "./draft-batch";
import { startDraftHandoff } from "./draft-copy";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { reviewSignerIn } from "./review-signature";

/** Single jobs share the submit gate. Only a draft member needs a handoff marker.
 * A balance read may have opened its wallet earlier, before the final key and gate checks. */
export async function reserveDraftSend(tx: InstallationTransaction, job: string, now: number) {
	const member = await tx.get<{ owner: string; current: number }>(sql`SELECT m.owner,
		EXISTS(SELECT 1 FROM provider_credential c WHERE c.provider=j.provider AND c.revision=j.revision
			AND c.ciphertext IS NOT NULL) AS current FROM draft_member m JOIN image_job j ON j.id=m.job_id
		WHERE m.job_id=${job}`);
	if (!member) return true;
	if (!member.current) {
		// D9 authorizes a single send on the key accepted at claim. The submit
		// gate also verifies that exact key and wire request in this transaction.
		if (!isProductionSeedream(job)) return false;
		const row = await tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${job}`);
		if (!row || !(await authenticSeedreamClaim(row, () => reviewSignerIn(tx)))) return false;
	}
	return startDraftHandoff(tx, member.owner, job, now);
}

/** After the runner returns, throws, or is abandoned on restart, never resend. The gate
 * marker separates a failed wallet read or shutdown from a possible model submission.
 * Keep a durable acknowledgement, rejection, cooldown or uncertain result intact. */
export async function finishDraftSend(
	tx: InstallationTransaction,
	owner: string,
	job: string,
	now: number,
) {
	const member = await tx.get<{ handoff_at: number | null }>(sql`SELECT handoff_at FROM draft_member
		WHERE job_id=${job} AND owner=${owner} AND live=1`);
	if (!member) return false;
	const unsent = member.handoff_at === null;
	await tx.run(sql`UPDATE image_job SET state=${unsent ? "rejected" : "unknown"},
		skipped=${unsent ? "interrupted" : null}, submission_recorded_at=${now},updated_at=${now},
		phase_changed_at=${now},wallet_open=0
		WHERE id=${job} AND file_phase IS NULL AND state='submitting' AND task_id IS NULL`);
	return releaseDraftMember(tx, owner, job);
}
