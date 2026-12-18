import { sql } from "drizzle-orm";
import { extensionDistinctOutput } from "../services/queue/contracts/seedance-extension";
import { type ImageJob, unpausedSql } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import { availableReviewSignerIn } from "./review-signature";
import { toapisCredentialPrefix } from "./toapis-credential";

type Reader = Pick<InstallationTransaction, "get">;
type Purpose = "ack" | "read" | "save" | "retry";

export async function permitsExtension(
	tx: Reader,
	job: ImageJob,
	purpose: Purpose,
	extensionTrial: boolean,
) {
	return !!(await authorizedExtensionOutput(tx, job, purpose, extensionTrial));
}

/** Bind the original draft handoff to this job. An upload grant alone
 * cannot authorize business lookup, even after dispatch recovery. */
export async function authorizedExtensionOutput(
	tx: Reader,
	job: ImageJob,
	purpose: Purpose | "links" | "disclose",
	extensionTrial: boolean,
) {
	if (!extensionTrial) return;
	const distinct = extensionDistinctOutput(job, await availableReviewSignerIn(tx));
	if (!distinct) return;
	const lookup = job.task_id === null && purpose === "read";
	if (
		purpose === "ack"
			? job.task_id !== null || job.file_phase !== "editing"
			: lookup
				? job.state !== "unknown" || job.file_phase !== "edit-unknown"
				: !job.task_id || job.file_phase !== "edit-recorded" || job.submission_recorded_at === null
	)
		return;
	// Recording the captured-key handoff and viewing retained links remain
	// possible after key removal. New provider work and link writes do not.
	const credential =
		purpose === "ack" || purpose === "disclose"
			? sql.empty()
			: sql`AND EXISTS(SELECT 1 FROM provider_credential c WHERE c.provider='toapis'
			AND c.revision=image_job.revision AND instr(c.ciphertext,${toapisCredentialPrefix})=1)`;
	const fence = {
		ack: sql.empty(),
		links: sql`AND state='completed'`,
		disclose: sql`AND state='completed'`,
		read: sql`AND read_token=${job.read_token}`,
		save: sql`AND state='completed' AND save_attempt=${job.save_attempt} AND save_hold IS NULL AND ${unpausedSql}`,
		retry: sql`AND state='completed' AND save_attempt IS NULL AND ${unpausedSql}`,
	}[purpose];
	const granted = await tx.get(sql`SELECT 1 FROM image_job WHERE ${sameDelivery(job)}
		AND file_owner=${job.file_owner} AND quote=${job.quote} AND accepted_unknown=1
		AND file_stop IS NULL AND state=${job.state} AND dispatch_started_at IS NOT NULL
		AND submission_recorded_at IS ${job.submission_recorded_at} ${fence}
		AND EXISTS(SELECT 1 FROM draft_member m WHERE m.job_id=image_job.id
			AND m.owner=image_job.file_owner AND m.handoff_at IS NOT NULL ${lookup ? sql`AND m.live=0` : sql.empty()})
		${credential}`);
	return granted ? distinct : undefined;
}
