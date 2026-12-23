import { sql } from "drizzle-orm";
import { toapisOrigin } from "../../shared/providers/toapis-origin";
import { isTaskId } from "../providers/image-job";
import { nanoOfficial } from "../providers/toapis/image";
import { resultWindowMs } from "../services/jobs/result-window";
import { contractReader } from "../services/queue/contract";
import type { Sign } from "../services/queue/contracts/sealed-input";
import { type ImageJob, isVideoJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { availableReviewSignerIn } from "./review-signature";

export const nanoBindingPrefix = "nano-continuation-v1:";

type Reader = Pick<InstallationTransaction, "get">;
type Parent = ImageJob & {
	task_id: string;
	link_expires_at: number | null;
	binding: string;
	contract: string;
};
type History = { cutoff: number; seal: string; reservation: string | null };

export function isNanoContinuationModel(job: ImageJob) {
	return (
		job.provider === "toapis" &&
		job.model === nanoOfficial &&
		(job.operation === "text-to-image" || job.operation === "reference-image-edit")
	);
}

function issued(job: ImageJob): job is Parent {
	if (
		!isNanoContinuationModel(job) ||
		!isTaskId(job.task_id) ||
		!job.binding ||
		!job.contract ||
		isVideoJob(job) ||
		contractReader(job.contract, "image", "toapis", job) !== "current"
	)
		return false;
	const claim = JSON.parse(job.contract);
	const key = claim.operationKey;
	return (
		key?.provider === "toapis" &&
		key.model === job.model &&
		key.operation === job.operation &&
		key.route === "POST /v1/images/generations" &&
		!claim.save &&
		typeof claim.rowDigest === "string" &&
		/^[a-f0-9]{64}$/.test(claim.rowDigest)
	);
}

function parentDigest(sign: Sign, job: Parent) {
	return sign(
		"nano-continuation-parent-v1",
		job.id,
		job.task_id,
		job.model,
		toapisOrigin,
		job.revision,
	);
}

function seal(sign: Sign, job: Parent, cutoff: number, reservation: string | null) {
	return sign(
		"nano-continuation-cutoff-v1",
		parentDigest(sign, job),
		job.binding,
		job.contract,
		job.created_at,
		job.submission_recorded_at,
		cutoff,
		reservation,
	);
}

function deadline(job: Parent) {
	const start = job.submission_recorded_at ?? job.created_at;
	const cap = start + resultWindowMs.toapis;
	const values = [start, cap, job.expires_at ?? cap, job.link_expires_at ?? cap];
	if (values.some((t) => !Number.isSafeInteger(t) || t < 0 || t > 8.64e15)) return 0;
	return Math.min(cap, job.expires_at ?? cap, job.link_expires_at ?? cap);
}

/** Only acknowledgement creates history. A missing row on an older job is never regenerated. */
export async function beginNanoHistory(tx: InstallationTransaction, job: ImageJob) {
	if (!issued(job)) return;
	const sign = await availableReviewSignerIn(tx);
	const end = deadline(job);
	if (!sign || !end) return;
	await tx.run(
		sql`INSERT INTO nano_continuation(job_id,cutoff,seal) VALUES(${job.id},${end},${seal(sign, job, end, null)})`,
	);
}

async function verified(db: Reader, job: Parent) {
	const stored = await db.get<History>(
		sql`SELECT cutoff,seal,reservation FROM nano_continuation WHERE job_id=${job.id}`,
	);
	if (!stored) return;
	const sign = await availableReviewSignerIn(db);
	if (!sign || stored.seal !== seal(sign, job, stored.cutoff, stored.reservation)) return;
	return { stored, sign };
}

export async function nanoParentIn(db: Reader, id: string, now: number) {
	const job =
		await db.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${id} AND state='completed'
		AND NOT EXISTS(SELECT 1 FROM image_batch WHERE id=image_job.batch_id AND closed_reason IS NULL)
		AND NOT EXISTS(SELECT 1 FROM image_job other WHERE other.provider='toapis' AND other.task_id=image_job.task_id AND other.id<>image_job.id)`);
	if (!job || !issued(job)) return;
	const history = await verified(db, job);
	if (!history) return;
	const cutoff = Math.min(history.stored.cutoff, deadline(job));
	if (!Number.isSafeInteger(now) || now < job.created_at || now >= cutoff) return;
	return {
		job,
		cutoff,
		digest: parentDigest(history.sign, job),
		reservation: history.stored.reservation,
	};
}

/**
 * Seal a pending GET before it starts. A failed write, lost signer or restart leaves the
 * reservation in place because a lost reply may have shortened the cutoff. Ordinary recovery
 * treats an interrupted child as uncertain and never sends it again.
 */
export async function changeNanoHistory(
	tx: InstallationTransaction,
	job: ImageJob,
	expiry: number | null,
	transition?: { from: string | null; to: string | null },
) {
	if (!issued(job)) return false;
	const history = await verified(tx, job);
	if (!history) return false;
	const { stored, sign } = history;
	if (transition && transition.from !== stored.reservation) return false;
	const cutoff = Math.min(stored.cutoff, deadline(job), expiry ?? Infinity);
	if (!Number.isSafeInteger(cutoff) || cutoff <= 0) return false;
	const reservation = transition ? transition.to : stored.reservation;
	if (cutoff === stored.cutoff && reservation === stored.reservation) return true;
	return !!(await tx.get(
		sql`UPDATE nano_continuation SET cutoff=${cutoff},reservation=${reservation},seal=${seal(sign, job, cutoff, reservation)} WHERE job_id=${job.id} AND seal=${stored.seal} RETURNING job_id`,
	));
}
