import { sql } from "drizzle-orm";
import { isProductionH3, isSharedOriginal } from "../services/queue/review-signature";
import type { ImageJob } from "./image-job-store";

/** Immutable fields that bind a status result to its reviewed task, including while queued. */
export function deliveryIdentity(job: ImageJob & { binding?: string }) {
	const shared = isSharedOriginal(job.id);
	return {
		id: job.id,
		revision: job.revision,
		provider: job.provider,
		model: job.model,
		operation: job.operation,
		binding: job.binding ?? null,
		contract: job.contract,
		task_id: job.task_id,
		video_terms: job.video_terms,
		save_seconds: job.save_seconds,
		business_id: job.business_id,
		batch_id: job.batch_id,
		slot: job.slot,
		attempt: job.attempt,
		file_phase: job.file_phase,
		file_references: job.file_references,
		...(shared && {
			quote: job.quote,
			accepted_unknown: job.accepted_unknown ?? null,
			created_at: job.created_at,
			submission_recorded_at: job.submission_recorded_at,
		}),
		...((shared || isProductionH3(job.id)) && {
			file_owner: job.file_owner,
			file_stop: job.file_stop,
			file_stop_slot: job.file_stop_slot,
			file_other_slot: job.file_other_slot,
			uncertain_from: job.uncertain_from,
			uncertain_until: job.uncertain_until,
			retry_state: job.retry_state,
			transient_failure: job.transient_failure,
		}),
	};
}

/** Apply the same comparison atomically with the status or Save write. */
export function sameDelivery(job: ImageJob) {
	return sql.join(
		Object.entries(deliveryIdentity(job)).map(
			([name, value]) => sql`${sql.identifier(name)} IS ${value}`,
		),
		sql` AND `,
	);
}
