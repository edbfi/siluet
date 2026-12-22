import { sql } from "drizzle-orm";
import { sharedVersion } from "../services/queue/contracts/shared-video-binding";
import { sharedDistinctOutput } from "../services/queue/contracts/shared-video-claim";
import {
	automaticStatusClose,
	currentCredential,
	type ImageJob,
	sameStatusRead,
} from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { availableReviewSignerIn } from "./review-signature";
import { originalWorkEnabled } from "./set-retry";

export async function currentSeedanceRead(tx: InstallationTransaction, job: ImageJob, now: number) {
	const closesAt = automaticStatusClose(job, now);
	if (
		closesAt === null ||
		sharedVersion(job.binding) !== 6 ||
		job.provider !== "poyo" ||
		job.model !== "seedance-1.0-pro" ||
		job.operation !== "text-to-video" ||
		!job.task_id ||
		job.submission_recorded_at === null ||
		job.submission_recorded_at < job.created_at ||
		job.completion_seen !== 0 ||
		job.save_attempt !== null ||
		job.save_due !== null ||
		job.save_hold !== null ||
		job.save_outcome !== null ||
		job.save_tries !== 0 ||
		job.updated_at === null ||
		!Number.isSafeInteger(job.updated_at) ||
		job.updated_at < job.submission_recorded_at ||
		job.updated_at > now
	)
		return;
	const distinctOutput = sharedDistinctOutput(job, await availableReviewSignerIn(tx));
	if (!distinctOutput) return;
	const current = await tx.get(sql`SELECT 1 FROM image_job WHERE ${sameStatusRead(job)}
 AND ${originalWorkEnabled} AND ${currentCredential} AND save_claimed_at IS NULL
 AND save_tries=0 AND completion_seen=0 AND link_expires_at IS NULL
 AND read_token IS ${job.read_token} AND video_observation_id IS ${job.video_observation_id}
 AND pause_reason IS ${job.pause_reason} AND next_read_at IS ${job.next_read_at}
 AND poll_deadline IS ${job.poll_deadline} AND video_poll_deadline IS NULL
 AND read_failures=${job.read_failures} AND updated_at=${job.updated_at} AND billing IS ${job.billing}
 AND NOT EXISTS (SELECT 1 FROM draft_member WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_member WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_layer_member WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_positioned WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_missing_retry WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_image WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_original WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_original_removal WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM gallery_staging WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM job_result_link WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM job_result_window WHERE job_id=image_job.id)
 AND NOT EXISTS (SELECT 1 FROM job_result_cutoff WHERE job_id=image_job.id)`);
	if (current)
		return {
			closesAt,
			distinctOutput,
			task: job.task_id,
			reserve: (until: number) => reserveSeedanceRead(tx, job, until),
		};
}

async function reserveSeedanceRead(tx: InstallationTransaction, job: ImageJob, until: number) {
	const token = crypto.randomUUID();
	if (
		!token ||
		token === job.read_token ||
		token === job.video_observation_id ||
		!Number.isSafeInteger(until)
	)
		return;
	return tx.get(sql`UPDATE image_job SET read_token=${token},video_observation_id=${token},next_read_at=${until}
 WHERE id=${job.id} AND read_token IS ${job.read_token} AND video_observation_id IS ${job.video_observation_id} AND next_read_at IS ${job.next_read_at} RETURNING id`);
}
