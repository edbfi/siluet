import { sql } from "drizzle-orm";
import { toapisOrigin } from "../../shared/providers/toapis-origin";
import { isTaskId } from "../providers/image-job";
import type { readOfflineSeedancePair } from "../providers/toapis/video";
import { statusUpdate } from "../services/jobs/observation";
import {
	seedanceTaskContract,
	validSeedancePairAgreement,
} from "../services/queue/contracts/seedance-pair-claim";
import { standaloneSharedJob } from "../services/queue/contracts/shared-video-claim";
import { canLookupSubmission, type ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { currentSnapshot } from "./inventory-store";
import { sameDelivery } from "./job-delivery";
import { recordPairIntents } from "./pair-completion";
import { listedAt } from "./pair-dispatch";
import { isolatedPairSql } from "./pair-isolation";
import { imagePollWindowMs, videoJobPollingWindowMs } from "./poll-windows";
import { nextProviderStart } from "./provider-gate";
import type { providerStore } from "./provider-store";
import { availableReviewSignerIn } from "./review-signature";
import { pairStoragePresent } from "./set-retry";
import { readAllowedAtSql } from "./status-cycle";

type Credentials = ReturnType<typeof providerStore>;
type Lookup = { job: ImageJob; token: string; until: number };
type Reply = Awaited<ReturnType<typeof readOfflineSeedancePair>>;

export async function seedanceLookupAccess(
	tx: InstallationTransaction,
	credentials: Credentials,
	job: ImageJob,
	now: number,
) {
	const sign = await availableReviewSignerIn(tx);
	if (!sign || !validSeedancePairAgreement(job, sign, "handoff")) return;
	const snapshot = await currentSnapshot(tx, toapisOrigin, "video");
	const checkedAt = listedAt(snapshot, job, now, "retrieve", job.model);
	if (checkedAt === null) return;
	const saved = await credentials.credential("toapis", job.revision, "toapis-video", "job", tx);
	if (saved?.origin !== toapisOrigin) return;
	return { sign, checkedAt };
}

// The only writer allowed to change this agreement during a lookup is
// the original POST's late receipt. It cannot grant a second lookup.
async function authority(
	tx: InstallationTransaction,
	credentials: Credentials,
	id: string,
	now: number,
	reserved?: Lookup,
	settling = false,
) {
	const job = await tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${id}
		AND dispatch_started_at=created_at AND skipped IS NULL AND rejection IS NULL
		AND pause_reason IS NOT 'private-task-id' AND completion_seen=0
		AND billing IS NULL AND expires_at IS NULL AND video_progress IS NULL
		AND save_hold IS NULL AND save_outcome IS NULL AND ${isolatedPairSql}
		AND NOT ${pairStoragePresent}
		AND NOT EXISTS (SELECT 1 FROM gallery_original WHERE job_id=image_job.id)
		AND NOT EXISTS (SELECT 1 FROM gallery_original_removal WHERE job_id=image_job.id)`);
	if (
		!job?.business_id ||
		!job.contract ||
		(job.task_id === null ? !canLookupSubmission(job) : !settling) ||
		!Number.isSafeInteger(now) ||
		now < job.created_at ||
		(job.updated_at !== null &&
			(!Number.isSafeInteger(job.updated_at) ||
				job.updated_at < job.created_at ||
				job.updated_at > now)) ||
		(job.submission_recorded_at !== null &&
			(!Number.isSafeInteger(job.submission_recorded_at) ||
				job.submission_recorded_at < job.created_at ||
				job.submission_recorded_at > now)) ||
		(job.read_token !== null && job.next_read_at === null) ||
		(job.next_read_at !== null &&
			(!Number.isSafeInteger(job.next_read_at) || job.next_read_at < job.created_at)) ||
		!standaloneSharedJob(job)
	)
		return;
	const access = await seedanceLookupAccess(tx, credentials, job, now);
	if (!access) return;
	if (reserved) {
		const { job: prior, token } = reserved;
		if (job.read_token !== token || job.video_observation_id !== token || !prior.contract) return;
		if (job.task_id !== null) {
			if (
				prior.submission_recorded_at !== null ||
				job.state !== "waiting" ||
				job.submission_recorded_at === null ||
				job.contract !==
					seedanceTaskContract(prior.contract, access.sign, job.task_id, job.submission_recorded_at)
			)
				return;
		} else if (job.contract !== prior.contract) return;
	}
	return { job, ...access, business: job.business_id, contract: job.contract };
}

export async function reserveSeedanceLookup(
	tx: InstallationTransaction,
	credentials: Credentials,
	id: string,
	now: number,
	token: string,
	until: number,
	enabled: () => boolean,
) {
	if (!Number.isSafeInteger(until) || until <= now || !token) return;
	const current = await authority(tx, credentials, id, now);
	if (!current || (await nextProviderStart(tx, "toapis", "query", now)) > now) return;
	const { job } = current;
	if (!enabled() || token === job.video_observation_id) return;
	const row = await tx.get(sql`UPDATE image_job SET read_token=${token},
		video_observation_id=${token}, next_read_at=${until}
		WHERE ${sameDelivery(job)} AND state='unknown' AND ${readAllowedAtSql}<=${now} RETURNING id`);
	return row && { job, token, until };
}

export async function currentSeedanceLookup(
	tx: InstallationTransaction,
	credentials: Credentials,
	reserved: Lookup,
	now: number,
) {
	const current = await authority(tx, credentials, reserved.job.id, now, reserved);
	if (
		!current ||
		current.job.next_read_at !== reserved.until ||
		(await nextProviderStart(tx, "toapis", "query", now)) > now
	)
		return;
	return { checkedAt: current.checkedAt, model: current.job.model, business: current.business };
}

export async function recordSeedanceLookup(
	tx: InstallationTransaction,
	credentials: Credentials,
	reserved: Lookup,
	now: number,
	reply: Reply,
	interval: number,
) {
	const current = await authority(tx, credentials, reserved.job.id, now, reserved, true);
	if (!current) return;
	const { job, contract, sign } = current;
	const { update } = statusUpdate(job, reply, now, interval);
	if (!Number.isSafeInteger(update.nextReadAt)) return;
	if (
		reply.kind !== "observed" ||
		!isTaskId(reply.taskId) ||
		(job.task_id !== null && job.task_id !== reply.taskId)
	) {
		// A failed lookup says nothing about a task attached by the POST.
		const pause =
			reply.kind === "observed"
				? "unknown-status"
				: job.task_id === null
					? update.note
					: job.pause_reason;
		return tx.get<ImageJob>(sql`UPDATE image_job SET pause_reason=${pause}, read_token=NULL,
			read_failures=${update.failures}, next_read_at=${update.nextReadAt}, updated_at=${now}
			WHERE ${sameDelivery(job)} AND read_token=${reserved.token} RETURNING *`);
	}
	const task = reply.taskId;
	const recorded = job.task_id === null ? now : job.submission_recorded_at;
	if (recorded === null || !Number.isSafeInteger(recorded + videoJobPollingWindowMs)) return;
	const bound =
		job.task_id === null ? seedanceTaskContract(contract, sign, task, recorded) : contract;
	const row = await tx.get<ImageJob>(sql`UPDATE image_job SET task_id=${task},contract=${bound},
		state=${reply.state}, submission_recorded_at=${recorded}, video_progress=${reply.progress ?? null},
		poll_deadline=${recorded + imagePollWindowMs.toapis}, video_poll_deadline=${recorded + videoJobPollingWindowMs},
		next_read_at=${update.nextReadAt},read_failures=0,read_token=NULL,pause_reason=NULL,
		throttle=0,retry_at=NULL,billing=${update.billing && JSON.stringify(update.billing)},
		completion_seen=${Number(update.completedObservation)},expires_at=${update.expiresAt},
		phase_changed_at=CASE WHEN state<>${reply.state} THEN ${now} ELSE phase_changed_at END, updated_at=${now}
		WHERE ${sameDelivery(job)} AND read_token=${reserved.token} RETURNING *`);
	if (!row) return;
	if (update.completedObservation) await recordPairIntents(tx, row, reply, now);
	return row;
}
