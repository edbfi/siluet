import { isDeepStrictEqual } from "node:util";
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
import { canLookupSubmission, cycleSpan, type ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { currentSnapshot } from "./inventory-store";
import { sameDelivery } from "./job-delivery";
import { pairExpiry, recordPairIntents } from "./pair-completion";
import { listedAt } from "./pair-dispatch";
import { isolatedPairSql } from "./pair-isolation";
import { imagePollWindowMs, videoJobPollingWindowMs } from "./poll-windows";
import { nextProviderStart } from "./provider-gate";
import type { providerStore } from "./provider-store";
import { availableReviewSignerIn } from "./review-signature";
import { pairStoragePresent } from "./set-retry";
import { cycleAt, readAllowedAtSql } from "./status-cycle";

type Credentials = ReturnType<typeof providerStore>;
type Purpose = "lookup" | "automatic";
type Read = { job: ImageJob; token: string; until: number; closesAt?: number };
type Reply = Awaited<ReturnType<typeof readOfflineSeedancePair>>;

async function accessForRead(
	tx: InstallationTransaction,
	credentials: Credentials,
	job: ImageJob,
	now: number,
) {
	const sign = await availableReviewSignerIn(tx);
	if (!sign || !validSeedancePairAgreement(job, sign, "handoff")) return;
	const snapshot = await currentSnapshot(tx, toapisOrigin, "video");
	const checkedAt = listedAt(snapshot, job, now, job.model);
	if (checkedAt === null) return;
	const saved = await credentials.credential("toapis", job.revision, "toapis-video", "job", tx);
	if (saved?.origin !== toapisOrigin) return;
	return { sign, checkedAt };
}

// RETURNING precedes any triggers on the job or its staging rows.
export async function recheckSeedanceRead(
	tx: InstallationTransaction,
	credentials: Credentials,
	row: ImageJob,
	now: number,
) {
	const saved = await tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${row.id}`);
	if (isDeepStrictEqual(row, saved)) return accessForRead(tx, credentials, row, now);
}

const undisputed = sql`(save_hold IS NULL AND save_outcome IS NULL AND ${isolatedPairSql}
		AND NOT EXISTS (SELECT 1 FROM gallery_original WHERE job_id=image_job.id)
		AND NOT EXISTS (SELECT 1 FROM gallery_original_removal WHERE job_id=image_job.id))`;

const availableForPair = sql`(${undisputed} AND NOT ${pairStoragePresent})`;

// Through first completion only. A lookup can race the original POST's
// receipt. An attached read can settle only the exact observation it reserved.
async function authority(
	tx: InstallationTransaction,
	credentials: Credentials,
	id: string,
	now: number,
	read: Purpose | Read,
	settling = false,
) {
	const reserved = typeof read === "string" ? undefined : read;
	const automatic = read === "automatic" || reserved?.closesAt !== undefined;
	const history = automatic
		? sql`(billing IS NULL OR CASE WHEN json_valid(billing) THEN json_type(billing)='object' ELSE 0 END)`
		: sql`billing IS NULL AND expires_at IS NULL AND video_progress IS NULL`;
	const job = await tx.get<
		ImageJob & { save_claimed_at: number | null }
	>(sql`SELECT * FROM image_job WHERE id=${id}
		AND dispatch_started_at=created_at AND skipped IS NULL AND rejection IS NULL
		AND pause_reason IS NOT 'private-task-id' AND completion_seen=0
		AND ${history}
		AND ${settling ? sql`1` : availableForPair}`);
	if (
		!job ||
		job.business_id === null ||
		job.business_id === "" ||
		!job.contract ||
		(!automatic && (job.task_id === null ? !canLookupSubmission(job) : !settling)) ||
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
	const access = await accessForRead(tx, credentials, job, now);
	if (!access) return;
	const isolated =
		!settling ||
		!!(await tx.get(sql`SELECT 1 FROM image_job WHERE id=${id} AND ${availableForPair}`));
	if (automatic) {
		const ack = job.submission_recorded_at;
		if (
			!job.task_id ||
			ack === null ||
			job.video_poll_deadline !== ack + videoJobPollingWindowMs ||
			(job.state !== "waiting" && job.state !== "running") ||
			(job.pause_reason !== null && job.pause_reason !== "temporary") ||
			job.next_read_at === null ||
			job.next_read_at < ack ||
			job.updated_at === null ||
			job.updated_at < ack ||
			!Number.isSafeInteger(job.read_failures) ||
			job.read_failures < 0 ||
			job.read_failures > 8 ||
			(reserved &&
				!isDeepStrictEqual(job, {
					...reserved.job,
					// A Gallery dispute freezes Save, but the reply still owns billing.
					...(!isolated && {
						phase_changed_at: job.phase_changed_at,
						save_tries: job.save_tries,
						save_attempt: job.save_attempt,
						save_due: job.save_due,
						save_hold: job.save_hold,
						save_outcome: job.save_outcome,
						save_claimed_at: job.save_claimed_at,
					}),
					read_token: reserved.token,
					video_observation_id: reserved.token,
					next_read_at: reserved.until,
				}))
		)
			return;
	} else if (reserved) {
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
	return { job, isolated, ...access, business: job.business_id, contract: job.contract };
}

export async function reserveSeedancePairRead(
	tx: InstallationTransaction,
	credentials: Credentials,
	id: string,
	now: number,
	token: string,
	until: number,
	enabled: () => boolean,
	purpose: Purpose,
) {
	if (!Number.isSafeInteger(until) || until <= now || !token) return;
	const current = await authority(tx, credentials, id, now, purpose);
	if (!current || (await nextProviderStart(tx, "toapis", "query", now)) > now) return;
	const { job } = current;
	const span = purpose === "automatic" ? cycleAt(cycleSpan(job), now) : undefined;
	if (purpose === "automatic" && !span?.open) return;
	if (!enabled() || token === job.video_observation_id) return;
	const row = await tx.get(sql`UPDATE image_job SET read_token=${token},
		video_observation_id=${token}, next_read_at=${until}
		WHERE ${sameDelivery(job)} AND state=${job.state} AND ${readAllowedAtSql}<=${now} RETURNING id`);
	return row && { job, token, until, closesAt: span?.open ? span.closesAt : undefined };
}

export async function currentSeedancePairRead(
	tx: InstallationTransaction,
	credentials: Credentials,
	reserved: Read,
	now: number,
) {
	const current = await authority(tx, credentials, reserved.job.id, now, reserved);
	if (
		!current ||
		current.job.next_read_at !== reserved.until ||
		(await nextProviderStart(tx, "toapis", "query", now)) > now
	)
		return;
	return {
		checkedAt: current.checkedAt,
		model: current.job.model,
		business: current.business,
		taskId: current.job.task_id,
	};
}

export async function recordSeedancePairRead(
	tx: InstallationTransaction,
	credentials: Credentials,
	reserved: Read,
	now: number,
	reply: Reply,
	interval: number,
) {
	const current = await authority(tx, credentials, reserved.job.id, now, reserved, true);
	if (!current) return;
	const { job, contract, sign, isolated } = current;
	const { update } = statusUpdate(job, reply, now, interval, reserved.closesAt);
	if (!Number.isSafeInteger(update.nextReadAt)) return;
	if (
		reply.kind !== "observed" ||
		!isTaskId(reply.taskId) ||
		(job.task_id !== null && job.task_id !== reply.taskId)
	) {
		// A late lookup can still deny access to the credential used for the POST.
		const pause =
			reply.kind === "observed"
				? "unknown-status"
				: job.task_id === null || reserved.closesAt !== undefined || update.note === "authorization"
					? update.note
					: job.pause_reason;
		const row =
			await tx.get<ImageJob>(sql`UPDATE image_job SET pause_reason=${pause}, read_token=NULL,
			read_failures=${update.failures}, next_read_at=${update.nextReadAt}, updated_at=${now}
			WHERE ${sameDelivery(job)} AND read_token=${reserved.token} RETURNING *`);
		return row && { row };
	}
	// A receipt or prior lookup already fixed the task and its polling span.
	let attach = sql.empty();
	if (job.task_id === null) {
		if (!Number.isSafeInteger(now + videoJobPollingWindowMs)) return;
		const bound = seedanceTaskContract(contract, sign, reply.taskId, now);
		attach = sql`task_id=${reply.taskId}, contract=${bound}, submission_recorded_at=${now},
			poll_deadline=${now + imagePollWindowMs.toapis}, video_poll_deadline=${now + videoJobPollingWindowMs},`;
	}
	const expiry =
		!isolated || update.state === "failed"
			? job.expires_at
			: job.task_id
				? pairExpiry(job, reply, true, now)
				: update.expiresAt;
	const row = await tx.get<ImageJob>(sql`UPDATE image_job SET ${attach}
		state=${update.state}, video_progress=${reply.progress ?? job.video_progress},
		next_read_at=${update.nextReadAt},read_failures=0,read_token=NULL,pause_reason=NULL,
		throttle=0,retry_at=NULL,billing=${update.billing && JSON.stringify(update.billing)},
		completion_seen=${Number(update.completedObservation)},expires_at=${expiry},
		phase_changed_at=CASE WHEN state<>${update.state} THEN ${now} ELSE phase_changed_at END, updated_at=${now}
		WHERE ${sameDelivery(job)} AND read_token=${reserved.token} RETURNING *`);
	if (!row) return;
	if (isolated && update.completedObservation) {
		const armed = await recordPairIntents(tx, row, reply, now);
		if (!(await tx.get(sql`SELECT 1 FROM image_job WHERE id=${row.id} AND ${undisputed}`)))
			throw Error("Pair staging lost Gallery ownership");
		return { row, completion: { armed } };
	}
	return { row };
}
