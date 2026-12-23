import { sql } from "drizzle-orm";
import { toapisOrigin } from "../../shared/providers/toapis-origin";
import type { TaskObservation } from "../providers/image-job";
import { pairCompletion } from "../providers/toapis/video/happywan-pair";
import type { statusUpdate } from "../services/jobs/observation";
import { validPairClaim } from "../services/queue/contracts/happywan-pair-claim";
import {
	automaticDue,
	automaticStatusClose,
	cycleSpan,
	type ImageJob,
	isReadPaused,
} from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { currentSnapshot } from "./inventory-store";
import { sameDelivery } from "./job-delivery";
import type { resultLinkStore } from "./job-result-links";
import { admitPairAgain, pairAgainDecision } from "./pair-again-admission";
import {
	firstPairWork,
	freshPairCompletion,
	type PairMember,
	pairExpiry,
	recordPairIntents,
} from "./pair-completion";
import { listedAt, pairListing } from "./pair-dispatch";
import { narrowPairIntent } from "./pair-intent";
import { type RecoverySnapshot, recoverPending, recoverySnapshot } from "./pair-recovery";
import { isolatedPairRead } from "./pair-removal-receipt";
import type { PairAgainAuthorization, PairRetryAuthorization } from "./pair-retry-access";
import { admitPairRetry, pairRetryDecision } from "./pair-retry-admission";
import { nextProviderStart } from "./provider-gate";
import { availableReviewSignerIn } from "./review-signature";
import { nextCheckAt, readAllowedAt, readAllowedAtSql } from "./status-cycle";

// The signed task and the original listing must still agree at both writes.
// No single-video status or Save permission is granted by this fixture.
async function authenticTask(
	tx: Pick<InstallationTransaction, "get">,
	job: ImageJob,
	shared?: PairLookups,
) {
	const signer = shared ? shared.sign : await availableReviewSignerIn(tx);
	return !!job.task_id && !!signer && validPairClaim(job, signer);
}

async function listed(tx: Pick<InstallationTransaction, "get">, job: ImageJob, now: number) {
	return (await authenticTask(tx, job)) ? pairListing(tx, job, now) : null;
}

async function readableListing(
	db: Pick<InstallationTransaction, "get" | "all">,
	job: ImageJob,
	now: number,
) {
	return (await isolatedPairRead(db, job.id)) ? listed(db, job, now) : null;
}

/** What every pair in one read shares. Never keep it for a later read or a claim. */
export async function pairLookups(db: Pick<InstallationTransaction, "get">, now: number) {
	return {
		sign: await availableReviewSignerIn(db),
		snapshot: await currentSnapshot(db, toapisOrigin, "video"),
		gate: await nextProviderStart(db, "toapis", "query", now),
	};
}
export type PairLookups = Awaited<ReturnType<typeof pairLookups>>;

// Detail may show the next manual read time. Only reservePairRead can claim a read.
export async function pairDetailAccess(
	db: Pick<InstallationTransaction, "get" | "all">,
	job: ImageJob,
	now: number,
	shared?: PairLookups,
) {
	if (
		job.pause_reason === "private-task-id" ||
		!Number.isSafeInteger(now) ||
		job.submission_recorded_at === null ||
		now < job.submission_recorded_at ||
		(job.updated_at !== null &&
			(!Number.isSafeInteger(job.updated_at) || job.updated_at < 0 || job.updated_at > now)) ||
		(job.read_token !== null && job.next_read_at === null) ||
		!(await isolatedPairRead(db, job.id)) ||
		!(await authenticTask(db, job, shared))
	)
		return;
	const checkedAt = shared
		? listedAt(shared.snapshot, job, now, "happywan")
		: await pairListing(db, job, now);
	if (checkedAt === null) return null;
	return {
		checkedAt,
		gate: Math.max(
			readAllowedAt(job),
			shared ? shared.gate : await nextProviderStart(db, "toapis", "query", now),
		),
	};
}

export async function manualPairReadAt(
	db: Pick<InstallationTransaction, "get" | "all">,
	job: ImageJob,
	now: number,
) {
	return (await pairDetailAccess(db, job, now))?.gate;
}

function matchesRead(job: ImageJob, reservation?: string) {
	return sql`${sameDelivery(job)} AND state=${job.state} AND pause_reason IS NOT 'private-task-id'
		AND completion_seen=${job.completion_seen} AND billing IS ${job.billing} AND expires_at IS ${job.expires_at}
		AND read_token IS ${reservation ?? job.read_token}
		AND video_observation_id IS ${reservation ?? job.video_observation_id}`;
}

function clockAllowsRead(now: number) {
	if (!Number.isSafeInteger(now) || now < 0) return sql`0`;
	return sql`(updated_at IS NULL OR (typeof(updated_at)='integer' AND updated_at BETWEEN 0 AND ${now}))`;
}

export async function automaticPairAt(
	db: Pick<InstallationTransaction, "get" | "all">,
	job: ImageJob,
	now: number,
) {
	const due = automaticDue(job, now);
	if (due === null) return null;
	const gate = await manualPairReadAt(db, job, now);
	return gate === undefined ? null : nextCheckAt(cycleSpan(job), due, now, gate);
}

function automaticFields(job: ImageJob, due: number | null) {
	return sql`pause_reason IS ${job.pause_reason} AND poll_deadline IS ${job.poll_deadline}
		AND video_poll_deadline IS NULL AND next_read_at IS ${due}`;
}

export async function reservePairRead(
	tx: InstallationTransaction,
	job: ImageJob,
	token: string,
	now: number,
	hold: number,
	enabled: () => boolean,
	purpose: "manual" | "automatic" | "recovery" = "manual",
) {
	if (
		!token ||
		token === job.video_observation_id ||
		!Number.isSafeInteger(now + hold) ||
		hold <= 0
	)
		return null;
	const closesAt = purpose === "automatic" ? automaticStatusClose(job, now) : undefined;
	if (closesAt === null) return null;
	const checkedAt = await readableListing(tx, job, now);
	if (
		checkedAt === null ||
		(await nextProviderStart(tx, "toapis", "query", now)) > now ||
		!enabled()
	)
		return null;
	const recovery = purpose === "recovery";
	const snapshot = recovery ? await recoverySnapshot(tx, job.id, now) : undefined;
	if (recovery && !snapshot) return null;
	// Even a cancelled read consumes the previous observation. Only its deadline is restored.
	const row =
		await tx.get(sql`UPDATE image_job SET read_token=${token}, video_observation_id=${token}, next_read_at=${now + hold}
		WHERE ${matchesRead(job)} AND ${clockAllowsRead(now)}
		AND ${closesAt === undefined ? sql`next_read_at IS ${job.next_read_at}` : automaticFields(job, job.next_read_at)}
		AND (read_token IS NULL OR next_read_at IS NOT NULL)
		AND ${readAllowedAtSql}<=${now} RETURNING id`);
	return row ? { snapshot, closesAt, until: now + hold } : null;
}

// A second connection can change the task or key after the reservation commits.
export async function currentPairRead(
	tx: InstallationTransaction,
	job: ImageJob,
	token: string,
	started: number,
	reserved: NonNullable<Awaited<ReturnType<typeof reservePairRead>>>,
) {
	if (
		!(await tx.get(
			sql`SELECT 1 FROM image_job WHERE ${matchesRead(job, token)} AND ${clockAllowsRead(started)}
				AND ${reserved.closesAt === undefined ? sql`1` : automaticFields(job, reserved.until)}`,
		))
	)
		return null;
	if (reserved.snapshot && !(await recoverySnapshot(tx, job.id, started, reserved.snapshot)))
		return null;
	return readableListing(tx, job, started);
}

// No handoff occurred. Release only this reservation, never a later reader's.
export function cancelPairRead(
	db: Pick<InstallationTransaction, "run">,
	job: ImageJob,
	token: string,
	until: number,
) {
	return db.run(sql`UPDATE image_job SET read_token=NULL,
		next_read_at=CASE WHEN next_read_at IS ${until} THEN ${job.next_read_at} ELSE next_read_at END
		WHERE ${sameDelivery(job)} AND read_token=${token} AND video_observation_id=${token}`);
}

export async function recordPairStatus(
	tx: InstallationTransaction,
	job: ImageJob,
	token: string,
	now: number,
	update: ReturnType<typeof statusUpdate>["update"],
	enabled: () => boolean,
	reply: TaskObservation,
	observedAt: number,
	recordLinks: ReturnType<typeof resultLinkStore>["recordPair"],
	recovery?: { snapshot: RecoverySnapshot; sent: number },
	retry?: PairAgainAuthorization | PairRetryAuthorization | { disputedUntil: number },
	priorUnchanged?: (member: PairMember) => Promise<boolean>,
	automaticUntil?: number,
) {
	const checkedAt = await listed(tx, job, now);
	if (checkedAt === null || !enabled()) return;
	const completed = update.completedObservation && update.state === "completed";
	if (completed && (!job.task_id || !pairCompletion(reply, job.task_id))) return;
	// After handoff, a Gallery conflict freezes Save. The authenticated status
	// still owns billing and its independent Jobs link window.
	const isolated = await isolatedPairRead(tx, job.id);
	const snapshot =
		isolated && recovery && (await recoverySnapshot(tx, job.id, recovery.sent, recovery.snapshot));
	const first = completed && (await freshPairCompletion(tx, job));
	// A sibling can publish or narrow its cutoff while the request is in flight.
	const work =
		isolated && completed && !first && !retry && (!recovery || snapshot)
			? await firstPairWork(tx, job.id, now, "settle")
			: undefined;
	// A pair deliberately carries no single result URL.
	let note: ImageJob["pause_reason"] =
		update.note === "result-unavailable" || update.note === "unsupported-video-result"
			? null
			: update.note;
	// Status Refresh can update the links and deadline but cannot resume Save.
	if (completed && !first) note = isReadPaused(job.pause_reason) ? job.pause_reason : null;
	if (retry && (first || recovery)) return;
	if (retry && "disputedUntil" in retry) {
		// A signed Retry was sent before a conflicting Gallery claim appeared.
		// Only the exact outstanding read can settle, with no Save changes.
		if (
			isolated ||
			now >= retry.disputedUntil ||
			!(await tx.get(sql`SELECT 1 FROM image_job WHERE ${matchesRead(job, token)}
  AND next_read_at IS ${retry.disputedUntil} AND updated_at IS ${job.updated_at}
  AND pause_reason IS ${job.pause_reason} AND read_failures IS ${job.read_failures}`))
		)
			return;
		note = completed ? null : update.note;
		retry = undefined;
	} else if (retry && !isolated) return;
	const again = retry && "removal" in retry && pairAgainDecision(job, reply, update);
	if (again) note = again.note;
	const decision =
		retry && "position" in retry && pairRetryDecision(job, retry.position, reply, update);
	if (decision) note = decision.note;
	const active = update.state === "waiting" || update.state === "running";
	const expiry =
		isolated && (active || completed)
			? pairExpiry(job, reply, active || first, now, work?.members)
			: job.expires_at;
	const row =
		await tx.get<ImageJob>(sql`UPDATE image_job SET state=${update.state}, pause_reason=${note},
		next_read_at=${update.nextReadAt}, read_token=NULL, read_failures=${update.failures},
		billing=${update.billing && JSON.stringify(update.billing)},
		completion_seen=MAX(completion_seen,${Number(completed)}),
		expires_at=${again ? again.expiresAt : decision ? decision.expiresAt : expiry},
		phase_changed_at=CASE WHEN state<>${update.state} THEN ${now} ELSE phase_changed_at END,
		updated_at=${now} WHERE ${matchesRead(job, token)} AND ${clockAllowsRead(now)}
		AND ${automaticUntil === undefined ? sql`1` : automaticFields(job, automaticUntil)} RETURNING *`);
	if (!row) return;
	if (work && row.expires_at !== work.job.expires_at)
		row.save_outcome = await narrowPairIntent(tx, work.job, work.members, {
			expiresAt: row.expires_at,
		});
	const recovered =
		snapshot && (completed || reply.kind === "temporary")
			? await recoverPending(tx, row, snapshot, reply, now)
			: undefined;
	const readmitted =
		again && retry && "removal" in retry
			? await admitPairAgain(tx, retry.removal, row, again, now)
			: undefined;
	const recheckAt = readmitted?.recheckAt;
	if (!completed) return { checkedAt, row, recheckAt };
	const armed = readmitted
		? readmitted.armed
		: decision && retry && "position" in retry
			? await admitPairRetry(tx, retry, row, decision, now, priorUnchanged)
			: isolated && first
				? await recordPairIntents(tx, row, reply, now)
				: recovered;
	const expiryChanged = await recordLinks(tx, row, reply, observedAt, first);
	return { checkedAt, row, recheckAt, completion: { armed, expiryChanged } };
}
