import { createHash } from "node:crypto";
import type { ImageJob } from "./image-job-store";

/** Bind the retained bytes to the reviewed claim and its eventual task. The random
 * Save attempt makes each revision unique, even for identical retries. No task ID
 * or credential is needed in the filename or a second persistent record. */
export function deliveryRevision(job: ImageJob, attempt: string, position: number, digest: string) {
	return createHash("sha256")
		.update(
			JSON.stringify([
				"delivery-v1",
				job.id,
				job.revision,
				job.binding,
				job.contract,
				job.task_id,
				attempt,
				position,
				digest,
			]),
		)
		.digest("hex")
		.slice(0, 32);
}
