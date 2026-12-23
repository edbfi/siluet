import { notInArray, type SQL, sql } from "drizzle-orm";
import { layerOperation } from "../../shared/gallery/positioned-layers";
import type { ProviderId } from "../../shared/providers/connections";
import {
	isTaskId,
	type Rejection,
	type StatusPause,
	type Submission,
	statusTimeoutMs,
	type TaskBilling,
	type TaskFailureReason,
	type TaskState,
} from "../providers/image-job";
import { awaitingPrivacyHold, pendingTaskChecks } from "../services/jobs/live-submissions";
import { resultExpiresAt } from "../services/jobs/result-window";
import { recoverableSavePause } from "../services/jobs/state";
import { capture } from "../services/queue/contracts/original-delivery";
import { isExtensionClaim } from "../services/queue/contracts/seedance-extension";
import { sharedClosed, sharedVersion } from "../services/queue/contracts/shared-video-binding";
import { authenticProductionClaim } from "../services/queue/contracts/single-claim";
import {
	isOriginalVideoId,
	isProductionOriginal,
	isSharedOriginal,
} from "../services/queue/review-signature";
import { retryTaskHolds, settleUnsentTrials } from "./draft-send";
import { permitsExtension } from "./extension-read";
import {
	extensionMarker,
	extensionWorkEnabled,
	isExtensionRead,
	jobStatusClosed,
	jobWorkEnabled,
} from "./extension-trial";
import { type FilePhase, type FileStop, readFileSlots } from "./file-attempt";
import { ordinaryOwner } from "./gallery-ownership";
import { enqueueImageSave } from "./gallery-staging";
import { markWalletOverlap, readJobHistory, uncertainUpload } from "./image-batch-store";
import {
	type CredentialAccess,
	credentialPermitsImage,
	imageCredentialAccess,
} from "./image-credential-access";
import type { Installation, InstallationTransaction, StudioDatabase } from "./installation";
import { sameDelivery } from "./job-delivery";
import { type ResultObservation, resultLinkStore } from "./job-result-links";
import { recordRefusal } from "./model-refusal";
import {
	beginNanoHistory,
	changeNanoHistory,
	isNanoContinuationModel,
	nanoBindingPrefix,
} from "./nano-continuation";
import {
	type PairDispatch,
	type PairSubmission,
	pairAllowed,
	pairReceipt,
	validPairTime,
} from "./pair-dispatch";
import { imagePollWindowMs, videoJobPollingWindowMs } from "./poll-windows";
import { nextProviderStart, recordProviderStart, recordQueryHold } from "./provider-gate";
import { availableReviewSignerIn, bindOriginalTask, reviewSignerIn } from "./review-signature";
import { extensionEnabled } from "./runtime-installation";
import {
	expiredSave,
	liveLinks,
	missingPositions,
	originalSet,
	originalWorkEnabled,
	pairClaimShape,
	pairMarkerPresent,
	pairMemberInTime,
	pairOutcomePresent,
	resultEnd,
} from "./set-retry";
import { type CycleSpan, cycleAt, cycleOpenSql, readAllowedAtSql } from "./status-cycle";
import { legacyToapisSlot, toapisCredentialPrefix } from "./toapis-credential";

export type JobState = "submitting" | "unknown" | "rejected" | TaskState;
export type StatusNote =
	| StatusPause
	| "private-task-id"
	| "credential-changed"
	| "temporary"
	| "result-unavailable"
	| "unsupported-video-result"
	| "returned-input"
	| "unverified-link"
	| "unsupported-image-result"
	| "unsupported-image-set"
	| "unsupported-layers"
	| "multiple-image-result";

export type SaveHold = "removed" | "unsupported" | "webm" | "failed";

export const unsupportedImageOutcome = JSON.stringify({ reason: "unsupported-image-result" });
/** Save stopped because the returned link led to a clip or sound this job submitted. */
export const returnedInputOutcome = JSON.stringify({ reason: "returned-input" });
/** Save stopped because every link left had led to one of the job's inputs. */
export const excludedLinkOutcome = JSON.stringify({ reason: "excluded-link" });
/** Save stopped because the record of such links was lost, so none can be trusted. */
export const unverifiedLinkOutcome = JSON.stringify({ reason: "unverified-link" });

/** A note that stops status reads until Refresh. A temporary or link-less read does not. */
export function isReadPaused(note: StatusNote | null) {
	return note !== null && note !== "temporary" && note !== "result-unavailable";
}
/** No note stops status reads, as `isReadPaused` is false. */
export const unpausedSql = sql`(image_job.pause_reason IS NULL OR image_job.pause_reason IN ('temporary','result-unavailable'))`;

// Revoke both fields when a pause commits. A fast resume must not
// authorize the old writer or charge it a failed attempt.
const revokeSave = (
	when: SQL | number,
) => sql`save_attempt=CASE WHEN ${when} AND NOT ${pairMarkerPresent} THEN NULL ELSE save_attempt END,
	save_claimed_at=CASE WHEN ${when} AND NOT ${pairMarkerPresent} THEN NULL ELSE save_claimed_at END`;
const revokeExtensionSave = revokeSave(extensionMarker);

export type ImageJob = {
	binding?: string;
	/** Required on full shared delivery rows. Projections may omit the consent flag. */
	accepted_unknown?: number;
	/** A local-file edit's upload and edit boundary (null for every other job). */
	file_phase: FilePhase | null;
	file_owner: string | null;
	/** Every reference of a file job, URLs included. */
	file_references: number | null;
	file_stop: FileStop | null;
	/** 1-based reference positions a stop names. */
	file_stop_slot: number | null;
	file_other_slot: number | null;
	batch_id: string | null;
	transient_failure: "service_busy" | "request_rate_limited" | null;
	slot: number | null;
	attempt: number | null;
	completion_seen: number;
	retry_state: "ready" | "watch" | "settlement" | "done" | null;
	retry_at: number | null;
	skipped:
		| "continuation-refused"
		| "continuation-unconfirmed"
		| "retry-evidence"
		| "cooldown"
		| "expired"
		| "interrupted"
		| null;
	throttle: number;
	id: string;
	provider: ProviderId;
	revision: number;
	quote: string;
	state: JobState;
	model: string;
	operation: string | null;
	/** A pending automatic Save and the earliest time the worker may act on it (D9). */
	save_due: number | null;
	save_hold: SaveHold | null;
	/** The claimed attempt's token: the fence for its outcome and its scratch name. */
	save_attempt: string | null;
	save_tries: number;
	/** A malformed image result or the position outcomes of a set that saved no member (JSON). */
	save_outcome: string | null;
	created_at: number;
	phase_changed_at: number | null;
	/** The image window's end, the first status-check span's (G13e); NULL ends automatic reads. */
	poll_deadline: number | null;
	business_id: string | null;
	video_terms: string | null;
	submission_recorded_at: number | null;
	video_poll_deadline: number | null;
	video_progress: number | null;
	video_observation_id: string | null;
	/** The video Save limit in seconds the job was claimed with; null for images and legacy jobs. */
	save_seconds: number | null;
	read_token: string | null;
	updated_at: number | null;
	task_id: string | null;
	next_read_at: number | null;
	read_failures: number;
	pause_reason: StatusNote | null;
	rejection: Rejection | null;
	failure_reason: TaskFailureReason | null;
	billing: string | null;
	expires_at: number | null;
	wallet_open: number;
	wallet_overlap: number;
	wallet_finish_by: number | null;
	wallet_before: string | null;
	wallet_before_at: number | null;
	wallet_after: string | null;
	wallet_after_at: number | null;
	/** The claimed Poyo.ai image job's recoverable contract (JSON), or NULL for shipped paths. */
	contract: string | null;
	/** The start of the first uncertain upload attempt, and the end of the last one plus 10 min. */
	uncertain_from: number | null;
	uncertain_until: number | null;
};

type JobKind = Partial<Pick<ImageJob, "business_id" | "video_terms">>;

/** A Video Queue job. Rows from before Poyo video carry only a ToAPIs correlation ID. */
export function isVideoJob(job: JobKind | undefined) {
	return !!job && (job.video_terms != null || job.business_id != null);
}

/** A ToAPIs correlation ID: lookup without a task ID, identity checks and settled billing. */
export function hasCorrelation(job: JobKind) {
	return job.business_id != null;
}

const modelHandoffPhases: readonly FilePhase[] = ["edit-unknown", "edit-recorded"];

/** A file job can read model status only after its generation reached the send boundary. */
export function hasModelHandoff(job: Partial<Pick<ImageJob, "file_phase">>) {
	return job.file_phase == null || modelHandoffPhases.includes(job.file_phase);
}

/** A withheld ID could come back on lookup, long after the submitted text left memory. */
export function canLookupSubmission(job: ImageJob) {
	return (
		job.state === "unknown" &&
		job.task_id === null &&
		job.pause_reason !== "private-task-id" &&
		hasCorrelation(job) &&
		hasModelHandoff(job)
	);
}

const noPrivacyHold = sql`image_job.pause_reason IS NOT 'private-task-id'`;

function sameLookup(job: ImageJob) {
	return sql`business_id=${job.business_id} AND revision=${job.revision}
		AND provider=${job.provider} AND model=${job.model}`;
}

const modelHandoffSql = sql`(image_job.file_phase IS NULL OR image_job.file_phase IN (${sql.join(
	modelHandoffPhases.map((phase) => sql`${phase}`),
	sql`, `,
)}))`;

export type JobCredentialScope = Pick<ImageJob, "provider" | "revision" | "model"> & JobKind;

export function jobCredentialAccess(job: JobCredentialScope): CredentialAccess {
	if (isVideoJob(job)) return job.provider === "poyo" ? "poyo-balance" : "toapis-video";
	return imageCredentialAccess(job.provider, job.model);
}

type DeadlineScope = JobKind &
	Pick<ImageJob, "video_poll_deadline" | "poll_deadline" | "submission_recorded_at" | "task_id">;

/**
 * The first status-check span's end, `d0` (G13e). A ToAPIs video stores its own. A Poyo video keeps
 * video_poll_deadline NULL (its CHECK requires a correlation ID), so the video window runs
 * from its durable acknowledgement. Before an acknowledgement the image window applies. A NULL
 * image deadline means automatic reads have ended; the job waits for Refresh.
 */
export function jobPollDeadline(job: DeadlineScope): number | null {
	if (job.video_poll_deadline != null) return job.video_poll_deadline;
	return isVideoJob(job) && job.submission_recorded_at != null && job.task_id != null
		? job.submission_recorded_at + videoJobPollingWindowMs
		: job.poll_deadline;
}

/** What the status-check cycle reads from a job (G13e): `d0` is its first span's end. */
export function cycleSpan(
	job: DeadlineScope & Pick<ImageJob, "id" | "created_at" | "provider" | "expires_at">,
): CycleSpan {
	return {
		d0: jobPollDeadline(job),
		provider: job.provider,
		acknowledgedAt: job.submission_recorded_at,
		expiresAt: resultExpiresAt(job),
	};
}

/** When an automatic check is due, or null if this job cannot take one. */
export function automaticDue(job: ImageJob, now: number) {
	const ack = job.submission_recorded_at;
	const due = job.next_read_at;
	if (
		(job.state !== "waiting" && job.state !== "running") ||
		(job.pause_reason !== null && job.pause_reason !== "temporary") ||
		job.video_poll_deadline !== null ||
		ack === null ||
		!Number.isSafeInteger(ack) ||
		ack < 0 ||
		now < ack ||
		due === null ||
		!Number.isSafeInteger(due) ||
		due < 0 ||
		!Number.isSafeInteger(now)
	)
		return null;
	return due;
}

export function automaticStatusClose(job: ImageJob, now: number) {
	const due = automaticDue(job, now);
	if (due === null || due > now) return null;
	// cycleSpan uses the signed video acknowledgement and rejects an unsafe retention end.
	const span = cycleAt(cycleSpan(job), now);
	return span?.open ? span.closesAt : null;
}

/** A Video Queue job, in SQL over `image_job`, as `isVideoJob`. */
export const videoJobSql = sql`(image_job.video_terms IS NOT NULL OR image_job.business_id IS NOT NULL)`;
/** The SQL twin of jobPollDeadline over image_job. */
export const pollDeadlineSql = sql`COALESCE(image_job.video_poll_deadline,
	CASE WHEN ${videoJobSql} AND image_job.task_id IS NOT NULL AND image_job.submission_recorded_at IS NOT NULL
		THEN image_job.submission_recorded_at+${videoJobPollingWindowMs} END,
	image_job.poll_deadline)`;

/**
 * The image window from `now` on the job's provider, for an acknowledgement recorded at `now`.
 * `image_job.provider` is CHECKed to `poyo` or `toapis`, so the ELSE branch is ToAPIs; a third
 * provider needs its own branch here and a value in `imagePollWindowMs`. A video row's acknowledgement
 * also writes it, but no reader uses it there: `jobPollDeadline` and `pollDeadlineSql` take the
 * video's own window once it is acknowledged.
 */
const pollWindowSql = (now: number) =>
	sql`CASE image_job.provider WHEN 'poyo' THEN ${now + imagePollWindowMs.poyo} ELSE ${now + imagePollWindowMs.toapis} END`;

type RecordedStatus = {
	job: ImageJob;
	armed: boolean;
	pending: boolean;
	resumed: boolean;
	stoppedSet: boolean;
};
export type StatusCommit = (
	write: (tx: InstallationTransaction) => Promise<RecordedStatus | undefined>,
) => Promise<RecordedStatus | undefined>;

// Include the state and time bounds. An older
// observation must never overwrite a newly shortened deadline.
function sameStatusJob(job: ImageJob) {
	const trial =
		sharedVersion(job.binding) === 6
			? sql`AND skipped IS ${job.skipped} AND rejection IS ${job.rejection} AND NOT ${pairMarkerPresent}`
			: sql.empty();
	return sql`${sameDelivery(job)} AND state=${job.state}
		AND created_at=${job.created_at} AND submission_recorded_at IS ${job.submission_recorded_at}
		AND expires_at IS ${job.expires_at} ${trial}`;
}

export function sameStatusRead(job: ImageJob) {
	return isProductionOriginal(job.id)
		? sql`${sameStatusJob(job)} AND save_attempt IS ${job.save_attempt} AND save_hold IS ${job.save_hold} AND save_due IS ${job.save_due} AND save_outcome IS ${job.save_outcome}`
		: sameDelivery(job);
}

// sameStatusJob binds every signed field to the snapshot. The installation
// key can change independently, so read it again in the same transaction.
async function authenticStatus(
	tx: InstallationTransaction,
	job: ImageJob,
	purpose: "task" | "wallet" = "task",
) {
	// A confirmed rejection closes the wallet with a claim seal but no provider task.
	if (job.task_id === null && !(purpose === "wallet" && job.state === "rejected")) return false;
	const sign = await availableReviewSignerIn(tx);
	return !!sign && authenticProductionClaim(job, async () => sign, purpose);
}

type StatusUpdate = {
	linksOnly?: boolean;
	retryDownload?: boolean;
	billingOnly?: boolean;
	result?: Pick<ResultObservation, "origin" | "links" | "gaps" | "returnedBackup">;
	/** Refresh can still settle an expired production task without arming retrieval. */
	statusOnly?: boolean;
	/** Only an approved production URL starts the link clock. Never store the URL. */
	originalLinkDeadline?: number;
	completedObservation: boolean;
	transientFailure: ImageJob["transient_failure"];
	retry: { state: ImageJob["retry_state"]; at: number | null } | null;
	queryAfter: number;
	progress?: number | null;
	recoveredTask?: string;
	lookup?: boolean;
	reviewed?: boolean;
	state: JobState;
	nextReadAt: number;
	failures: number;
	note: StatusNote | null;
	failureReason: TaskFailureReason | null;
	billing: TaskBilling | null;
	expiresAt: number | null;
	/** What a first completion records instead of an intent when its read has no usable link (D9). */
	saveHold: SaveHold | null;
	/** The hold's cause is a returned clip or sound. */
	returnedInput?: boolean;
};

// A balance read has a bounded timeout. Allow time to load its pinned credential first.
const walletFinishWindowMs = 2 * statusTimeoutMs;

export const currentCredential = sql`EXISTS (
		SELECT 1 FROM provider_credential c WHERE c.provider=image_job.provider
			AND c.revision=image_job.revision AND c.ciphertext IS NOT NULL AND (${credentialPermitsImage(sql`image_job.model`)} OR ${videoJobSql})
	)`;

/** Metadata alone cannot distinguish a current credential from one whose local
 * key is unreadable. Check each revision once at the provider level, then let
 * currentCredential enforce the additional Seedream permission per job. */
export async function jobCredentialState(
	tx: Pick<StudioDatabase, "all">,
	readable: (scope: JobCredentialScope) => boolean,
) {
	const revisions = await tx.all<
		Pick<JobCredentialScope, "provider" | "revision"> & { seedream: number | null }
	>(
		sql`SELECT provider,revision,seedream FROM provider_credential WHERE ciphertext IS NOT NULL ORDER BY provider`,
	);
	const unavailable = revisions.filter(
		(scope) => !readable({ ...scope, model: "", video_terms: "" }),
	);
	const credential = unavailable.length
		? sql`(${currentCredential} AND image_job.provider NOT IN (${sql.join(
				unavailable.map((r) => sql`${r.provider}`),
				sql`,`,
			)}))`
		: currentCredential;
	return { credential, access: JSON.stringify([revisions, unavailable]) };
}

/** Unavailable sets and decompositions keep their manifest until an eligible retry replaces it. */
export const noGalleryItemSql = sql`NOT EXISTS (SELECT 1 FROM gallery_image g
	LEFT JOIN gallery_positioned p ON p.job_id=g.job_id WHERE g.job_id=image_job.id
	AND (g.state!='unavailable' OR (g.set_attempt IS NULL AND p.attempt IS NULL)))`;
/**
 * A set that saved no member and whose every recorded position is final (refused, failed or
 * undelivered): another download cannot change it, so Retry download keeps its outcomes. Its
 * members must be an array, as Jobs parses them (`failedSet`). Null-safe, so `NOT` of it is never
 * NULL: an outcome without members is simply not final.
 */
export const finalSetOutcomeSql = sql`(image_job.save_outcome IS NOT NULL
	AND json_type(image_job.save_outcome, '$.members') IS 'array' AND NOT EXISTS (
		SELECT 1 FROM json_each(image_job.save_outcome, '$.members')
		WHERE json_extract(value, '$.state')='unavailable'))`;
/** A completed result the creator may retry: its link has not expired and reads are not paused. */
export const retryableSql = (now: number) =>
	sql`image_job.state='completed' AND NOT ${expiredSave(now)} AND ${unpausedSql}`;

// A replacement permanently ends Download again on a legacy ToAPIs revision.
// A paused read can be refreshed, so the warning must outlast the pause.
const legacyDownload = sql`image_job.state='completed' AND image_job.task_id IS NOT NULL
	AND NOT ${finalSetOutcomeSql} AND (
		(image_job.save_hold='removed' AND ${noGalleryItemSql}) OR
		(image_job.save_hold IS NULL AND EXISTS (
			SELECT 1 FROM gallery_image g WHERE g.job_id=image_job.id AND g.state='unavailable'
		))
	)`;

// A terminal task can still report a charge or refund on Refresh, even after its link expires.
// ToAPIs image jobs store pending billing as unknown. Only Refresh can resolve it.
const unresolvedBilling = sql`image_job.task_id IS NOT NULL AND image_job.state IN ('completed','failed')
	AND json_extract(image_job.billing, '$.status') IN ('pending','unknown')`;

const legacySlot = sql`(image_job.provider='toapis' AND EXISTS (SELECT 1 FROM provider_credential WHERE ${legacyToapisSlot}))`;
const jobsUsingCredential = (
	provider: ProviderId,
	now: number,
	extensionTrial: boolean,
) => sql`FROM image_job WHERE provider=${provider} AND ${currentCredential} AND (
	(${jobWorkEnabled(extensionTrial)} AND (
		state IN ('submitting','waiting','running') OR
		(state='unknown' AND business_id IS NOT NULL AND ${modelHandoffSql} AND ${noPrivacyHold}) OR
		(${legacySlot} AND (${unresolvedBilling}))
	)) OR
	(${legacySlot} AND ${pairOutcomePresent} AND ${unresolvedBilling}) OR
	(${originalWorkEnabled} AND ${extensionWorkEnabled(extensionTrial)} AND (
		(state='completed' AND NOT ${expiredSave(now)} AND ${noGalleryItemSql}
			AND ((save_due IS NOT NULL AND save_hold IS NULL) OR (save_hold='failed' AND NOT ${finalSetOutcomeSql}
				AND json_type(save_outcome,'$.preview') IS NULL))) OR
		(${missingPositions()} AND ${liveLinks(now)} AND image_job.task_id IS NOT NULL) OR
		(${legacySlot} AND ${legacyDownload} AND ${liveLinks(now)})
	))
)`;

export const legacyToapisJobCount = (now: number, extensionTrial: boolean) =>
	sql`(SELECT count(*) ${jobsUsingCredential("toapis", now, extensionTrial)})`;

// Only the polling archive changes this.
const warnForPollingPairs: boolean = false;
// A waiting file must start before its cutoff. A stopped one can offer Retry until then, also
// after a rejected replacement. A started transfer can finish after every deadline. Past the
// result window allow twice its time limit, which also covers the handoff and publication.
// A replacement awaiting its check can finish after the cutoff.
// Keep warning through pauses, cooldowns and billing disputes, even if Retry is closed.
const finishedPair = (now: number) => sql`(state='completed' AND save_hold IS NULL
	AND EXISTS (SELECT 1 FROM gallery_pair_member m WHERE m.job_id=image_job.id AND (
		m.claimed_at>${now - 2 * capture.totalMs} OR (${resultEnd}>${now} AND (
			m.attempt IS NOT NULL OR (m.outcome='damaged' AND m.due IS NULL AND m.hold IS NULL)
			OR (${pairMemberInTime(now)} AND (
				(m.due<${resultEnd} AND ${pairMemberInTime(sql`m.due`)})
				OR (m.hold='failed' AND json_extract(m.details,'$.reason') IS NOT 'expired'))))))))`;
const pairNeedsKey = (now: number) => sql`EXISTS (SELECT 1 FROM image_job WHERE provider='toapis'
	AND (state IN ('submitting','waiting','running') OR ${finishedPair(now)}) AND ${pairClaimShape}
	AND EXISTS (SELECT 1 FROM provider_credential c WHERE c.provider=image_job.provider
		AND c.revision=image_job.revision AND instr(c.ciphertext,${toapisCredentialPrefix})=1))`;

export const jobsNeedCredential = (
	provider: ProviderId,
	now: number,
	extensionTrial: boolean,
	pairs = warnForPollingPairs,
) => sql`(EXISTS (
	SELECT 1 FROM image_batch b JOIN provider_credential c ON c.provider=b.provider AND c.revision=b.revision
	WHERE b.provider=${provider} AND b.closed_reason IS NULL AND c.ciphertext IS NOT NULL
) OR EXISTS (
	SELECT 1 ${jobsUsingCredential(provider, now, extensionTrial)}
)${pairs && provider === "toapis" ? sql` OR ${pairNeedsKey(now)}` : sql.empty()})`;

export async function skipImageSend(
	tx: InstallationTransaction,
	id: string,
	reason: NonNullable<ImageJob["skipped"]>,
	now: number,
	until: number | null,
	/** Only while the job's dispatch is the one that started then, or, for null, has not started. */
	started?: number | null,
) {
	await tx.run(sql`UPDATE image_job SET state='rejected',skipped=${reason},updated_at=${now},phase_changed_at=${now},retry_at=${until},
		submission_recorded_at=${now},wallet_open=0,retry_state=NULL WHERE id=${id} AND file_phase IS NULL AND state='submitting' AND submission_recorded_at IS NULL
		AND ${started === undefined ? sql`1` : sql`dispatch_started_at IS ${started}`}`);
}

type DispatchCheck = (tx: InstallationTransaction) => Promise<boolean | { interruptedAt: number }>;

async function checkDispatch(
	tx: InstallationTransaction,
	id: string,
	now: number,
	check: DispatchCheck,
) {
	const allowed = await check(tx);
	if (allowed === true) return true;
	await skipImageSend(tx, id, "interrupted", allowed === false ? now : allowed.interruptedAt, null);
	return false;
}

export function imageJobStore(installation: Installation, clock: () => number = Date.now) {
	const { use } = installation;
	const links = resultLinkStore(installation, clock);
	const byId = (id: string) => sql`SELECT * FROM image_job WHERE id=${id}`;

	return {
		get: (id: string) => use((db) => db.get<ImageJob>(byId(id))),
		hasPromptClaim: (id: string) =>
			use(async (db) =>
				Boolean(
					await db.get(sql`SELECT 1 FROM image_job WHERE id=${id} AND batch_id IS NULL
					UNION ALL SELECT 1 FROM image_batch WHERE id=${id} LIMIT 1`),
				),
			),
		list: () =>
			use((db) => db.all<ImageJob>(sql`SELECT * FROM image_job ORDER BY created_at DESC, id`)),
		/** Every job and its file slots, read together so a phase and its slots agree. */
		snapshot: () =>
			use((db) =>
				db.transaction(async (tx) => {
					const jobs = await readJobHistory(tx);
					return { jobs, slots: await readFileSlots(tx, jobs) };
				}),
			),

		async recover(now: number) {
			await retryTaskHolds(installation, now);
			return use((db) =>
				db.transaction(
					async (tx) => {
						await tx.run(
							sql`UPDATE image_batch SET closed_reason='interrupted',closed_at=MIN(deadline,${now}) WHERE closed_reason IS NULL`,
						);
						await tx.run(sql`UPDATE image_job SET retry_state=NULL WHERE batch_id IS NOT NULL`);
						// An interrupted attempt may have been accepted without a durable task ID.
						// File attempts recover through their own phases first.
						// Keep live sends submitting until the privacy decision commits. The same
						// immediate transaction excludes a competing send reservation.
						const pending = pendingTaskChecks(installation.id);
						await settleUnsentTrials(tx, now);
						await tx.run(sql`UPDATE image_job SET state='unknown', updated_at=${now}, phase_changed_at=${now}
						WHERE state='submitting' AND file_phase IS NULL AND task_id IS NULL
						AND ${notInArray(sql`id`, pending)}`);
						// A second server can start while a live server finishes its after-balance.
						await tx.run(sql`UPDATE image_job SET wallet_open=0
						WHERE wallet_open=1 AND wallet_finish_by<=${now}`);
					},
					{ behavior: "immediate" },
				),
			);
		},

		beginDispatch(
			id: string,
			provider: ProviderId,
			now: number,
			check?: DispatchCheck,
			pair?: PairDispatch,
		) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						if (
							pair &&
							(!check ||
								provider !== "toapis" ||
								pair.started !== now ||
								!(await pairAllowed(tx, id, pair, null, now)))
						)
							return;
						if (provider === "poyo" && isSharedOriginal(id)) {
							const claim = await tx.get<Pick<ImageJob, "binding" | "created_at">>(
								sql`SELECT binding,created_at FROM image_job WHERE id=${id}`,
							);
							if (
								claim &&
								sharedVersion(claim.binding) === 6 &&
								(!Number.isSafeInteger(now) || now < 0 || now < claim.created_at)
							)
								return;
						}
						const job = await tx.get<{ id: string }>(sql`UPDATE image_job
						SET dispatch_started_at=${now}, updated_at=${now}, wallet_open=${Number(provider === "poyo")}
						WHERE id=${id} AND provider=${provider} AND state='submitting' AND dispatch_started_at IS NULL
						AND file_phase IS NULL AND ${pair ? sql`1` : originalWorkEnabled} AND ${extensionWorkEnabled(extensionEnabled(installation))}
						RETURNING id`);
						if (!job) return;
						if (check && !(await checkDispatch(tx, id, now, check))) return;
						if (provider !== "poyo") return job;
						// Replacement keys can still debit the same wallet. An uncertain send
						// stays open because the provider's terminal outcome is unverified.
						await markWalletOverlap(tx, now);
						return job;
					},
					{ behavior: "immediate" },
				),
			);
		},

		recordBefore(id: string, balance: string | null, now: number, check?: DispatchCheck) {
			const write = async (db: Pick<StudioDatabase, "run">) => {
				await db.run(sql`UPDATE image_job SET wallet_before=${balance},
				wallet_before_at=${balance === null ? null : now}
				WHERE id=${id} AND dispatch_started_at IS NOT NULL AND submission_recorded_at IS NULL
					AND state IN ('submitting','unknown')`);
				return true;
			};
			if (!check) return use(write);
			return use((db) =>
				db.transaction(
					async (tx) => {
						if (!(await checkDispatch(tx, id, now, check))) return false;
						return write(tx);
					},
					{ behavior: "immediate" },
				),
			);
		},

		recordSubmission(
			id: string,
			submission: Submission,
			now: number,
			initialWait: number,
			throttleUntil = 0,
			fileOwner?: string,
			check?: (tx: InstallationTransaction) => Promise<boolean>,
			pair?: PairSubmission,
		) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const job = await tx.get<
							ImageJob & { binding: string; dispatch_started_at: number | null }
						>(sql`SELECT * FROM image_job WHERE id=${id}`);
						if (!job) return;
						const closed = sharedClosed(job);
						if (!closed && isExtensionClaim(job) && !extensionEnabled(installation)) return;
						// A refused acknowledgement follows the same fenced write as a lost reply.
						// Never attach an existing ToAPIs task to a continuation, including its parent.
						const continued = job.binding.startsWith(nanoBindingPrefix);
						const extension = !closed && isExtensionClaim(job);
						const ambiguous =
							submission.kind === "accepted" &&
							(continued || extension) &&
							(!isTaskId(submission.taskId) ||
								(continued &&
									(await tx.get(
										sql`SELECT 1 FROM image_job WHERE provider='toapis' AND task_id=${submission.taskId} AND id<>${id}`,
									))) ||
								(extension &&
									!(await permitsExtension(tx, job, "ack", extensionEnabled(installation)))));
						const result: Submission = ambiguous ? { kind: "unknown" } : submission;
						const handoff = fileOwner
							? sql`file_owner=${fileOwner} AND file_phase='editing'`
							: sql`file_phase IS NULL`;
						const receipt = pair ? await pairReceipt(tx, job, pair, result, now) : null;
						if (
							pair
								? !receipt
								: closed ||
									(isOriginalVideoId(id) && !check) ||
									(check && !(await check(tx))) ||
									(sharedVersion(job.binding) === 6 && !(await ordinaryOwner(tx, id))) ||
									(isProductionOriginal(id) &&
										((result.kind === "accepted" && !isTaskId(result.taskId)) ||
											!(await authenticProductionClaim(job, () => reviewSignerIn(tx), "receipt"))))
						) {
							// The POST may have reached the provider. Never attach a task to a changed claim.
							const time = pair && !validPairTime(pair, now) ? pair.latest : now;
							await tx.run(sql`UPDATE image_job SET state='unknown',
								file_phase=${fileOwner ? "edit-unknown" : null},updated_at=${time},phase_changed_at=${time}
								WHERE id=${id} AND ${handoff} AND state='submitting'
								AND submission_recorded_at IS NULL AND task_id IS NULL`);
							return;
						}

						const state: JobState =
							result.kind === "accepted"
								? "waiting"
								: result.kind === "throttled"
									? job.batch_id
										? "rejected"
										: "unknown"
									: result.kind;
						const taskId = result.kind === "accepted" ? result.taskId : null;
						// Another handle may already have reserved a lookup during recovery.
						// Revoke that reader in the same write that withholds the identifier.
						const read =
							pair && "seedanceProof" in pair && result.kind === "rejected"
								? sql`read_token=NULL, next_read_at=NULL`
								: result.kind === "unknown" && result.reason === "private-task-id"
									? sql`pause_reason='private-task-id', read_token=NULL, next_read_at=NULL`
									: sql`next_read_at=CASE WHEN business_id IS NOT NULL THEN MAX(COALESCE(next_read_at,0),${now + initialWait}) ELSE ${taskId ? now + initialWait : null} END`;
						const contract = receipt?.contract
							? sql`contract=${receipt.contract},`
							: taskId &&
									(job.binding.startsWith("original-") || isExtensionClaim(job)) &&
									job.contract
								? sql`contract=${await bindOriginalTask(tx, job.contract, taskId, isSharedOriginal(id) ? now : undefined)},`
								: sql.empty();
						const rejection = result.kind === "rejected" ? result.reason : null;
						if (job.batch_id && rejection)
							await tx.run(sql`UPDATE image_batch SET closed_reason='rejection', closed_at=${now}
					WHERE id=${job.batch_id} AND closed_reason IS NULL`);
						// A definite reply supersedes an inconclusive business-ID lookup.
						const clearLookupNote =
							pair &&
							"seedanceProof" in pair &&
							(taskId || result.kind === "rejected") &&
							(job.pause_reason === "missing-task" ||
								job.pause_reason === "unknown-status" ||
								job.pause_reason === "temporary")
								? sql`pause_reason=NULL,`
								: sql.empty();
						const recorded =
							await tx.get<ImageJob>(sql`UPDATE image_job SET state=${state}, task_id=${taskId}, ${contract} ${clearLookupNote}
					file_phase=${fileOwner ? (state === "unknown" ? "edit-unknown" : "edit-recorded") : null},
					rejection=${rejection}, ${read},
				video_poll_deadline=CASE WHEN business_id IS NOT NULL AND ${taskId} IS NOT NULL THEN ${now + videoJobPollingWindowMs} END,
					updated_at=${now}, phase_changed_at=${now}, submission_recorded_at=${now}, throttle=${Number(result.kind === "throttled")},
					retry_state=CASE WHEN ${taskId} IS NOT NULL THEN retry_state WHEN batch_id IS NOT NULL AND ${result.kind}='throttled' THEN 'ready' END,
					retry_at=${throttleUntil || null},
					poll_deadline=CASE WHEN ${taskId} IS NOT NULL THEN ${pollWindowSql(now)} ELSE poll_deadline END,
					wallet_finish_by=CASE WHEN batch_id IS NULL AND wallet_open=1 AND NOT ${uncertainUpload} AND ${state}='rejected' THEN ${now + walletFinishWindowMs} END,
					wallet_open=CASE WHEN wallet_open=1 AND ${uncertainUpload} AND ${state}='rejected' THEN 0 ELSE wallet_open END
					WHERE id=${id} AND dispatch_started_at IS NOT NULL AND submission_recorded_at IS NULL
						AND ${handoff}
						AND state IN ('submitting','unknown') AND task_id IS NULL RETURNING *`);
						if (recorded && taskId && isNanoContinuationModel(recorded))
							await beginNanoHistory(tx, recorded);
						// A Poyo.ai image permission refusal is kept for the job's key revision.
						if (
							recorded &&
							rejection === "permission" &&
							job.provider === "poyo" &&
							!isVideoJob(job)
						)
							await recordRefusal(tx, id, now);
						return recorded;
					},
					{ behavior: "immediate" },
				),
			);
		},

		/** Whether a file attempt's dispatcher may still read the closing balance under its key. */
		canReadFileWallet(id: string, owner: string, now: number) {
			return use((db) =>
				db.get(sql`SELECT 1 FROM image_job WHERE id=${id} AND file_owner=${owner}
				AND wallet_open=1 AND wallet_finish_by>${now} AND ${currentCredential} AND ${originalWorkEnabled}`),
			);
		},

		/** A reviewed status read may yield again before delivering a link or reading the wallet. */
		currentStatus(job: ImageJob, purpose: "wallet" | { attempt: string }) {
			const pending =
				purpose === "wallet"
					? sql`wallet_open=1 AND wallet_finish_by IS ${job.wallet_finish_by}`
					: sql`save_attempt=${purpose.attempt} AND save_hold IS NULL AND save_due IS NOT NULL AND save_outcome IS ${job.save_outcome}`;
			return use((db) =>
				db.transaction(async (tx) => {
					const row = await tx.get<ImageJob>(
						sql`SELECT * FROM image_job WHERE ${sameStatusJob(job)} AND ${currentCredential} AND ${pending}`,
					);
					return !!row && authenticStatus(tx, row, purpose === "wallet" ? "wallet" : "task");
				}),
			);
		},

		finishWallet(
			target: string | ImageJob,
			balance: string | null,
			now: number,
			fileOwner?: string,
		) {
			const id = typeof target === "string" ? target : target.id;
			const current =
				typeof target === "string"
					? currentCredential
					: sql`${currentCredential} AND ${sameStatusJob(target)}`;
			const close = (db: Pick<StudioDatabase, "run">, sample: string | null) =>
				db.run(sql`UPDATE image_job SET wallet_open=0,
				wallet_after=CASE WHEN ${current} AND wallet_finish_by>${now} THEN ${sample} END,
				wallet_after_at=CASE WHEN ${current} AND wallet_finish_by>${now} AND ${sample} IS NOT NULL THEN ${now} END
				WHERE id=${id} AND wallet_open=1 ${typeof target === "string" ? sql.empty() : sql`AND wallet_finish_by IS ${target.wallet_finish_by}`} ${fileOwner ? sql`AND file_owner=${fileOwner}` : sql.empty()}
					AND NOT EXISTS(SELECT 1 FROM draft_copy WHERE granted_to=${id}
						AND outcome IN ('granted','uploading','retrying'))`);
			if (typeof target === "string" || balance === null) return use((db) => close(db, balance));
			return use((db) =>
				db.transaction(
					async (tx) => close(tx, (await authenticStatus(tx, target, "wallet")) ? balance : null),
					{ behavior: "immediate" },
				),
			);
		},

		recordMissingCredential(id: string) {
			return use((db) =>
				db.run(sql`UPDATE image_job SET pause_reason='credential-changed',${revokeExtensionSave}
				WHERE id=${id} AND ${jobWorkEnabled(extensionEnabled(installation))} AND ${noPrivacyHold} AND (task_id IS NOT NULL OR business_id IS NOT NULL)`),
			);
		},

		reserveRead(
			id: string,
			token: string,
			clock: () => number,
			holdMs: number,
			automatic: boolean,
			lookup?: ImageJob,
			saveAttempt?: string,
		) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const now = clock();
						const holdUntil = now + holdMs;
						const automaticGuard = automatic
							? sql`AND ${cycleOpenSql(pollDeadlineSql, now)} AND ((state IN ('waiting','running') AND (pause_reason IS NULL OR pause_reason='temporary')) OR (retry_state IN ('settlement','watch')
					AND EXISTS (SELECT 1 FROM image_batch WHERE id=image_job.batch_id AND closed_reason IS NULL AND deadline>${now})))
					AND pause_reason IS NOT 'credential-changed'`
							: sql``;
						const enabled =
							saveAttempt === undefined
								? jobWorkEnabled(extensionEnabled(installation))
								: originalWorkEnabled;
						const job = await tx.get<ImageJob>(sql`${byId(id)} AND ${enabled}`);
						if (lookup && awaitingPrivacyHold(installation.id, id)) return;
						if (!job || (lookup ? !canLookupSubmission(job) : !hasModelHandoff(job))) return;
						if (jobStatusClosed(job, extensionEnabled(installation))) return;
						if (saveAttempt !== undefined && job.save_attempt !== saveAttempt) return;
						const until = await nextProviderStart(tx, job.provider, "query", now);
						if (until > now) {
							await tx.run(
								sql`UPDATE image_job SET next_read_at=MAX(${readAllowedAtSql},${until}) WHERE id=${id}`,
							);
							return;
						}
						const identity = lookup
							? sql`${sameLookup(lookup)} AND state='unknown' AND task_id IS NULL AND ${noPrivacyHold}`
							: sql`task_id IS NOT NULL`;
						const reserved =
							await tx.get<ImageJob>(sql`UPDATE image_job SET read_token=${token}, next_read_at=${holdUntil}
				WHERE id=${id} AND ${identity} AND ${readAllowedAtSql}<=${now}
					AND ${currentCredential} ${automaticGuard} RETURNING *`);
						if (reserved) await recordProviderStart(tx, job.provider, "query", now);
						return reserved;
					},
					{ behavior: "immediate" },
				),
			);
		},

		async identityConflict(id: string, taskId: string) {
			await use((db) =>
				db.run(
					sql`UPDATE image_job SET pause_reason='unknown-status',${revokeExtensionSave} WHERE id=${id} AND ${extensionWorkEnabled(extensionEnabled(installation))} AND business_id IS NOT NULL AND task_id IS NOT NULL AND task_id<>${taskId}`,
				),
			);
		},
		currentRead(job: ImageJob, token: string) {
			const select = sql`SELECT * FROM image_job WHERE ${sameStatusRead(job)}
				AND read_token=${token} AND ${currentCredential} AND ${noPrivacyHold} AND ${jobWorkEnabled(extensionEnabled(installation))}`;
			return use((db) =>
				db.transaction(async (tx) => {
					const row = await tx.get<ImageJob>(select);
					return (
						row && {
							...row,
							authorized: isExtensionRead(job)
								? await permitsExtension(tx, job, "read", extensionEnabled(installation))
								: !isProductionOriginal(job.id) || (await authenticStatus(tx, job)),
						}
					);
				}),
			);
		},
		releaseUnread(id: string, token: string, nextReadAt: number) {
			return use((db) =>
				db.run(sql`UPDATE image_job SET read_token=NULL, next_read_at=${nextReadAt}
				WHERE id=${id} AND read_token=${token}`),
			);
		},

		recordStatus(
			job: ImageJob,
			token: string,
			now: number,
			update: StatusUpdate,
			commit: StatusCommit = (write) =>
				use((db) => db.transaction(write, { behavior: "immediate" })),
		) {
			const { id, provider, task_id } = job;
			const production = isProductionOriginal(id);
			// Only a business-ID lookup may learn a task ID during the read.
			const extension = isExtensionRead(job);
			const fenced = production || update.reviewed || job.operation === layerOperation;
			const identity = extension
				? sameStatusJob(job)
				: update.lookup && !production
					? sql`${sameLookup(job)} AND ((state='unknown' AND task_id IS NULL) OR task_id=${update.recoveredTask ?? null})`
					: fenced
						? sameStatusRead(job)
						: sql`task_id IS ${task_id} AND operation IS NOT ${layerOperation}`;
			const authority =
				production || update.reviewed
					? currentCredential
					: sql`(NOT ${videoJobSql} OR ${currentCredential})`;
			// A guarded image status cannot renew a deadline shortened during the read.
			// Keep NULL when neither side has an explicit expiry (the set uses its fallback).
			const expiresAt =
				production || (update.reviewed && !isVideoJob(job))
					? sql`CASE WHEN expires_at IS NULL OR expires_at > ${update.expiresAt}
						THEN ${update.expiresAt} ELSE expires_at END`
					: sql`${update.expiresAt}`;
			const retry = update.retry
				? sql`retry_state=CASE WHEN EXISTS(SELECT 1 FROM image_batch WHERE id=image_job.batch_id AND deadline>${now} AND closed_reason IS NULL)
					THEN ${update.retry.state} END, retry_at=${update.retry.at},`
				: sql``;
			return commit(async (tx) => {
				if (extension && !extensionEnabled(installation)) return;
				// A provider hold applies even if this job lost its authority during the GET.
				if (update.queryAfter > now) await recordQueryHold(tx, provider, update.queryAfter);
				if (
					jobStatusClosed(job, extensionEnabled(installation)) ||
					(production && !(await authenticStatus(tx, job))) ||
					(extension && !(await permitsExtension(tx, job, "read", extensionEnabled(installation))))
				) {
					// Only pause the same reservation. Discard all provider evidence.
					const pause = sql`${identity} AND ${authority}`;
					await tx.run(sql`UPDATE image_job SET read_token=NULL,
						pause_reason=CASE WHEN ${pause} THEN 'held-contract' ELSE pause_reason END
						${extension || isOriginalVideoId(id) ? sql`,${revokeSave(pause)}` : sql.empty()}
						WHERE id=${id} AND read_token=${token}`);
					return;
				}
				// An identity conflict fences the writer. Malformed files in a matching completion do not.
				const pauseTransfer = (isOriginalVideoId(id) || extension) && isReadPaused(update.note);
				if (update.linksOnly && (!pauseTransfer || update.completedObservation)) {
					// A matching ToAPIs delivery can shorten an outstanding capture's
					// deadline. Keep the cached URL and the current attempt.
					const shorten =
						provider === "toapis" &&
						isSharedOriginal(id) &&
						update.saveHold !== "unsupported" &&
						update.result?.links.some((link) => link.role === "primary")
							? sql`expires_at=${expiresAt},`
							: sql.empty();
					const current = await tx.get<ImageJob>(sql`UPDATE image_job SET read_token=NULL,
						${shorten}next_read_at=${update.nextReadAt}, read_failures=${update.failures} WHERE read_token=${token}
						AND ${sameStatusJob(job)} AND state='completed' AND ${currentCredential}
						AND ${jobWorkEnabled(extensionEnabled(installation))} RETURNING *`);
					if (!current) {
						await tx.run(
							sql`UPDATE image_job SET read_token=NULL WHERE id=${id} AND read_token=${token}`,
						);
						return;
					}
					// With no pending Save, clear only the read pause so the owner can
					// choose Retry or Download again. Keep the existing download hold.
					if (
						update.result &&
						current.save_attempt === null &&
						current.save_due === null &&
						(recoverableSavePause(current.pause_reason) ||
							(current.pause_reason === "unsupported-image-set" && update.note === null))
					) {
						await tx.run(sql`UPDATE image_job SET pause_reason=NULL WHERE id=${id}`);
						current.pause_reason = null;
					}
					// A signed extension completion can settle even when the file failed
					// validation. A matching task failure can still dispute a charge.
					if (update.result || update.billingOnly || (extension && update.completedObservation)) {
						const billing = update.billing && JSON.stringify(update.billing);
						if (billing && billing !== current.billing) {
							await tx.run(sql`UPDATE image_job SET billing=${billing} WHERE id=${id}`);
							current.billing = billing;
						}
					}
					if (update.result)
						await links.record(tx, {
							...update.result,
							job: current,
							observedAt: now,
							firstCompletion: false,
							expiresAt: update.expiresAt,
						});
					if (isNanoContinuationModel(current))
						await changeNanoHistory(tx, current, update.expiresAt);
					return { job: current, armed: false, pending: false, resumed: false, stoppedSet: false };
				}
				const recoveredContract =
					extension && update.lookup && update.recoveredTask && job.contract
						? sql`contract=${await bindOriginalTask(tx, job.contract, update.recoveredTask)},`
						: sql.empty();
				// The first transition into completed records the intent to save, or its hold (D9).
				const first = sql`${Number(!update.statusOnly)} AND state<>'completed' AND ${update.state}='completed' AND save_hold IS NULL
					AND ${noGalleryItemSql}`;
				// A later malformed result stops an outstanding Save. Set transfer clears
				// save_due when it starts, retaining the attempt until verification.
				const captured = sql`(json_type(save_outcome,'$.captureSet') IS 'text')`;
				const malformed = sql`state='completed' AND ${update.state}='completed'
					AND ${update.saveHold}='unsupported'`;
				// An unsupported video result also ends Retry after a failed download.
				// A later Refresh can clear the status note, but cannot undo this hold.
				const unsupported = sql`${malformed} AND ${noGalleryItemSql}
					AND (((save_due IS NOT NULL OR (${captured} AND save_attempt IS NOT NULL)) AND save_hold IS NULL)
						OR (save_hold='failed' AND ${Number(update.note === "unsupported-video-result")}))`;
				// A missing-position retry already has a manifest. Retire both the
				// transfer and any pending publication without changing that revision.
				const cancelMissing = sql`(${malformed} AND save_hold IS NULL AND ${originalSet} AND NOT ${noGalleryItemSql}
					AND (save_attempt IS NOT NULL OR json_type(save_outcome,'$.missing') IS 'text'))`;
				// A linkless recovery already spent its read. Stop transfers, but let
				// local verification publish any originals captured before the pause.
				const failedResume =
					(production || update.retryDownload) && !update.statusOnly && update.saveHold === "failed"
						? sql`state='completed' AND NOT ${unpausedSql} AND save_due IS NOT NULL
							AND save_hold IS NULL AND save_attempt IS NULL AND ${noGalleryItemSql}`
						: sql`0`;
				const failedHold = sql`((${failedResume}) AND NOT ${captured})`;
				const stopSet = sql`(${captured} AND ((${failedResume}) OR (${unsupported}) OR ${cancelMissing}))`;
				const previous = await tx.get<
					Pick<ImageJob, "state" | "save_due" | "pause_reason" | "completion_seen"> & {
						sameResult: number;
						disputed: number;
						stoppedSet: number;
						cancelMissing: number;
					}
				>(
					sql`SELECT state, save_due, pause_reason, completion_seen,
						${pairMarkerPresent} AS disputed,
						${update.result ? sql`(${sameStatusJob(job)} AND ${currentCredential})` : sql`0`} AS sameResult, ${stopSet} AS stoppedSet, ${cancelMissing} AS cancelMissing FROM image_job WHERE id=${id}`,
				);
				// Leave staging charged until the paused writer exits.
				const cancelTransfer = Number(
					Boolean(previous?.stoppedSet || previous?.cancelMissing || pauseTransfer),
				);
				// Only the read that creates the hold can explain why Save stopped. Refresh
				// and credential changes may replace the status note independently.
				const cause =
					update.saveHold !== "unsupported"
						? null
						: update.returnedInput
							? returnedInputOutcome
							: update.note === "unsupported-image-result"
								? unsupportedImageOutcome
								: null;
				const holdOutcome = cause
					? sql`WHEN (${first}) OR (${unsupported}) THEN ${cause}`
					: sql.empty();
				// A restart can lose the URL even before the first transfer begins.
				const cutoff =
					production && update.originalLinkDeadline !== undefined
						? sql`WHEN save_outcome IS NULL AND ((${first}) OR save_due IS NOT NULL)
							THEN ${JSON.stringify({ retryUntil: update.originalLinkDeadline })}`
						: sql.empty();
				// Waiting and running are both tracking; Save's hold is its own ending.
				const saveEnded = previous?.disputed ? sql`0` : sql`((${unsupported}) OR ${failedHold})`;
				const phaseChange = sql`((state<>${update.state} AND NOT (state IN ('waiting','running')
					AND ${update.state} IN ('waiting','running'))) OR ${saveEnded})`;
				// A Wan status profile can outlive a damaged binding. Its status
				// and billing remain independent of any disputed Save.
				const saveChanges = previous?.disputed
					? sql.empty()
					: sql`expires_at=${expiresAt},
				save_due=CASE WHEN ${first} THEN CASE WHEN ${update.saveHold} IS NULL THEN ${now} END
					WHEN (${failedResume}) OR (${unsupported}) THEN NULL ELSE save_due END,
				save_hold=CASE WHEN ${first} THEN ${update.saveHold} WHEN ${failedHold} THEN 'failed'
					WHEN ${unsupported} AND NOT ${captured} THEN 'unsupported'
					ELSE save_hold END,
				${revokeSave(cancelTransfer)},
				save_outcome=CASE WHEN ${previous?.stoppedSet ?? 0} THEN json_set(save_outcome,'$.stop',json('true'))
					${holdOutcome} ${cutoff} ELSE save_outcome END,`;
				const saved = await tx.get<ImageJob>(sql`UPDATE image_job SET state=${update.state},
				${saveChanges}
				${recoveredContract} task_id=COALESCE(task_id,${update.recoveredTask ?? null}),
				file_phase=CASE WHEN file_phase='edit-unknown' AND ${update.recoveredTask ?? null} IS NOT NULL THEN 'edit-recorded' ELSE file_phase END,
				submission_recorded_at=CASE WHEN task_id IS NULL AND ${update.recoveredTask ?? null} IS NOT NULL THEN ${now} ELSE submission_recorded_at END,
				poll_deadline=CASE WHEN task_id IS NULL AND ${update.recoveredTask ?? null} IS NOT NULL THEN ${pollWindowSql(now)} ELSE poll_deadline END,
				video_poll_deadline=CASE WHEN task_id IS NULL AND ${update.recoveredTask ?? null} IS NOT NULL THEN ${now + videoJobPollingWindowMs} ELSE video_poll_deadline END,
				video_observation_id=CASE WHEN ${videoJobSql} THEN ${token} END,
				video_progress=COALESCE(${update.progress ?? null},video_progress),
				next_read_at=${update.nextReadAt}, read_token=NULL, read_failures=${update.failures},
				completion_seen=MAX(completion_seen,${Number(update.completedObservation)}),
				${retry} pause_reason=${update.note}, billing=${update.billing && JSON.stringify(update.billing)},
				transient_failure=COALESCE(${update.transientFailure},transient_failure),failure_reason=COALESCE(${update.failureReason}, failure_reason),
				updated_at=${now},
				phase_changed_at=CASE WHEN ${phaseChange} THEN ${now} ELSE phase_changed_at END,
				wallet_finish_by=CASE WHEN batch_id IS NULL AND wallet_open=1 AND NOT ${uncertainUpload} AND state IN ('waiting','running')
					AND ${update.state} IN ('completed','failed') THEN ${now + walletFinishWindowMs} ELSE wallet_finish_by END,
				wallet_open=CASE WHEN wallet_open=1 AND ${uncertainUpload} AND ${update.state} IN ('completed','failed') THEN 0 ELSE wallet_open END
				WHERE id=${id} AND read_token=${token} AND ${noPrivacyHold} AND ${authority} AND ${identity} AND ${jobWorkEnabled(extensionEnabled(installation))} RETURNING *`);
				if (!saved && (production || extension || job.operation === layerOperation)) {
					// Discard this observation without clearing any newer reservation.
					await tx.run(
						sql`UPDATE image_job SET read_token=NULL WHERE id=${id} AND read_token=${token}`,
					);
				}
				if (!saved || !previous) return;
				// Computed from the values before and after this read, not from RETURNING alone.
				const armed =
					previous.state !== "completed" &&
					previous.save_due === null &&
					saved.state === "completed" &&
					saved.save_due !== null;
				if (armed && (production || !isVideoJob(saved))) await enqueueImageSave(tx, id);
				// An earlier completion's intent is still waiting for the worker.
				const pending =
					!previous.disputed &&
					!armed &&
					previous.state === "completed" &&
					saved.state === "completed" &&
					saved.save_due !== null &&
					saved.save_hold === null &&
					Boolean(
						await tx.get(sql`SELECT 1 FROM image_job WHERE id=${id} AND ${noGalleryItemSql}`),
					);
				const resumed =
					pending && isReadPaused(previous.pause_reason) && !isReadPaused(saved.pause_reason);
				// Bind the newly recovered task ID and the original reservation in the
				// same transaction as completion, billing and the first Save intent.
				if (previous.sameResult && update.result && saved.state === "completed") {
					await links.record(tx, {
						...update.result,
						job: saved,
						observedAt: now,
						firstCompletion: !previous.completion_seen,
						expiresAt: job.expires_at,
					});
				}
				if (isNanoContinuationModel(saved)) await changeNanoHistory(tx, saved, update.expiresAt);
				return {
					job: saved,
					armed,
					pending,
					resumed,
					stoppedSet: !previous.disputed && Boolean(previous.stoppedSet),
				};
			});
		},

		async needsCredential(provider: ProviderId, now: number) {
			const row = await use((db) =>
				db.get<{ needed: number }>(
					sql`SELECT ${jobsNeedCredential(provider, now, extensionEnabled(installation))} AS needed`,
				),
			);
			return row?.needed === 1;
		},
	};
}
