import { sql } from "drizzle-orm";
import { authenticExtensionClaim } from "../services/queue/contracts/seedance-extension";
import { type ImageJob, unpausedSql } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import { availableReviewSignerIn } from "./review-signature";
import { toapisCredentialPrefix } from "./toapis-credential";

/** Bind the original draft handoff to this job. An upload grant alone
 * cannot authorize business lookup, even after dispatch recovery. */
export async function permitsExtension(
	tx: Pick<InstallationTransaction, "get">,
	job: ImageJob,
	purpose: "ack" | "read" | "save" | "retry",
	extensionTrial: boolean,
) {
	if (!extensionTrial) return false;
	const sign = await availableReviewSignerIn(tx);
	if (!sign || !authenticExtensionClaim(sign, job)) return false;
	const lookup = job.task_id === null && purpose === "read";
	if (
		purpose === "ack"
			? job.task_id !== null || job.file_phase !== "editing"
			: lookup
				? job.state !== "unknown" || job.file_phase !== "edit-unknown"
				: !job.task_id || job.file_phase !== "edit-recorded" || job.submission_recorded_at === null
	)
		return false;
	// A matching acknowledgement records the result of a handoff that already
	// happened. Only subsequent reads and Save need the same credential today.
	const credential =
		purpose === "ack"
			? sql.empty()
			: sql`AND EXISTS(SELECT 1 FROM provider_credential c WHERE c.provider='toapis'
			AND c.revision=image_job.revision AND instr(c.ciphertext,${toapisCredentialPrefix})=1)`;
	const fence = {
		ack: sql.empty(),
		read: sql`AND read_token=${job.read_token}`,
		save: sql`AND state='completed' AND save_attempt=${job.save_attempt} AND save_hold IS NULL AND ${unpausedSql}`,
		retry: sql`AND state='completed' AND save_attempt IS NULL AND ${unpausedSql}`,
	}[purpose];
	return !!(await tx.get(sql`SELECT 1 FROM image_job WHERE ${sameDelivery(job)}
		AND file_owner=${job.file_owner} AND quote=${job.quote} AND accepted_unknown=1
		AND file_stop IS NULL AND state=${job.state} AND dispatch_started_at IS NOT NULL
		AND submission_recorded_at IS ${job.submission_recorded_at} ${fence}
		AND EXISTS(SELECT 1 FROM draft_member m WHERE m.job_id=image_job.id
			AND m.owner=image_job.file_owner AND m.handoff_at IS NOT NULL ${lookup ? sql`AND m.live=0` : sql.empty()})
		${credential}`));
}
