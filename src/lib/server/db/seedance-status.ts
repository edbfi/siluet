import { sql } from "drizzle-orm";
import { decimalText } from "../providers/image-job";
import type { statusUpdate } from "../services/jobs/observation";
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
import { type FirstResult, recordFirstResult } from "./seedance-completion";
import { originalWorkEnabled } from "./set-retry";

type Reservation = { token: string; until: number };

// Poyo reports a single credit amount. Only accept what the trial writer stores.
function validBilling(value: string | null) {
	if (value === null) return true;
	try {
		const credits = decimalText(JSON.parse(value)?.credits);
		return credits !== null && value === JSON.stringify({ status: "reported", credits });
	} catch {
		return false;
	}
}

// Authenticate the original, due job at send time. For a reply, only the
// three columns written by the reservation may have moved since then.
async function statusSnapshot(
	tx: InstallationTransaction,
	job: ImageJob,
	now: number,
	reservation?: Reservation,
) {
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
		!Number.isSafeInteger(job.read_failures) ||
		job.read_failures < 0 ||
		job.read_failures > 8 ||
		!validBilling(job.billing) ||
		job.updated_at === null ||
		!Number.isSafeInteger(job.updated_at) ||
		job.updated_at < job.submission_recorded_at ||
		job.updated_at > now
	)
		return;
	const distinctOutput = sharedDistinctOutput(job, await availableReviewSignerIn(tx));
	if (!distinctOutput) return;
	const where = sql`${sameStatusRead(job)}
 AND ${originalWorkEnabled} AND ${currentCredential} AND save_claimed_at IS NULL
 AND retry_state IS NULL AND save_tries=0 AND completion_seen=0 AND link_expires_at IS NULL
 AND read_token IS ${reservation?.token ?? job.read_token} AND video_observation_id IS ${reservation?.token ?? job.video_observation_id}
 AND pause_reason IS ${job.pause_reason} AND next_read_at IS ${reservation?.until ?? job.next_read_at}
 AND phase_changed_at IS ${job.phase_changed_at}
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
 AND NOT EXISTS (SELECT 1 FROM job_result_cutoff WHERE job_id=image_job.id)`;
	return { where, closesAt, distinctOutput, task: job.task_id };
}

export async function currentSeedanceRead(tx: InstallationTransaction, job: ImageJob, now: number) {
	const snapshot = await statusSnapshot(tx, job, now);
	if (!snapshot) return;
	const { where, closesAt, distinctOutput, task } = snapshot;
	if (await tx.get(sql`SELECT 1 FROM image_job WHERE ${where}`))
		return {
			closesAt,
			distinctOutput,
			task,
			reserve: (until: number) => reserveSeedanceRead(tx, job, until),
			defer: (until: number) =>
				tx.run(sql`UPDATE image_job SET next_read_at=${until} WHERE ${where}`),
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
	const reserved =
		await tx.get(sql`UPDATE image_job SET read_token=${token},video_observation_id=${token},next_read_at=${until}
 WHERE id=${job.id} AND read_token IS ${job.read_token} AND video_observation_id IS ${job.video_observation_id} AND next_read_at IS ${job.next_read_at} RETURNING id`);

	return reserved ? { token, until } : undefined;
}

export async function recordSeedanceStatus(
	tx: InstallationTransaction,
	job: ImageJob,
	reservation: Reservation & { sent: number; closesAt: number },
	observed: number,
	update: ReturnType<typeof statusUpdate>["update"],
	first?: FirstResult,
) {
	if (!Number.isSafeInteger(update.nextReadAt) || update.nextReadAt < 0) return;
	const snapshot = await statusSnapshot(tx, job, reservation.sent, reservation);
	if (!snapshot || snapshot.closesAt !== reservation.closesAt) return;
	if (update.completedObservation) {
		if (
			update.state !== "completed" ||
			!first ||
			(first.primary && !snapshot.distinctOutput(first.primary.url))
		)
			return;
		return recordFirstResult(tx, snapshot.where, job, observed, update, first);
	}
	if (!["waiting", "running", "failed"].includes(update.state)) return;
	const failure =
		update.state === "failed" ? sql`phase_changed_at=${observed},wallet_open=0,` : sql.empty();
	return tx.get<ImageJob>(sql`UPDATE image_job SET ${failure} state=${update.state},updated_at=${observed},
 next_read_at=${update.nextReadAt},read_failures=${update.failures},pause_reason=${update.note},
 billing=${update.billing && JSON.stringify(update.billing)},read_token=NULL
 WHERE ${snapshot.where} RETURNING *`);
}
