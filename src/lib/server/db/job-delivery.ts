import { sql } from "drizzle-orm";
import type { ImageJob } from "./image-job-store";

/** Immutable fields that bind a status result to its reviewed task, including while queued. */
export function deliveryIdentity(job: ImageJob & { binding?: string }) {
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
