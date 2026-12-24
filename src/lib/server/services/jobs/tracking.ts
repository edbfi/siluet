import { sql } from "drizzle-orm";
import { isExtMediaJob } from "#lib/shared/media-catalog/seedance-ext.ts";
import { canRunAgain } from "../../../shared/prompts/run-again";
import type { ProviderId } from "../../../shared/providers/connections";
import { isFresh } from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { retryTaskHolds } from "../../db/draft-send";
import {
	isExtensionRead,
	isOpenProTrial,
	jobActionsClosed,
	jobStatusClosed,
} from "../../db/extension-trial";
import { contractSources } from "../../db/file-positions";
import { type BatchStop, imageBatchStore, retryStillSupported } from "../../db/image-batch-store";
import {
	canLookupSubmission,
	cycleSpan,
	hasModelHandoff,
	type ImageJob,
	imageJobStore,
	isReadPaused,
	isVideoJob,
	jobCredentialAccess,
	type StatusCommit,
	type StatusNote,
	skipImageSend,
} from "../../db/image-job-store";
import type { Installation, InstallationTransaction, StudioDatabase } from "../../db/installation";
import { deliveryIdentity } from "../../db/job-delivery";
import { linksClosed } from "../../db/job-result-links";
import { nanoBindingPrefix, nanoParentIn } from "../../db/nano-continuation";
import { type PairDispatch, pairAllowed, validPairTime } from "../../db/pair-dispatch";
import type { reopenedPairs } from "../../db/pair-recovery";
import {
	type PairAgainAction,
	type PairRetryAction,
	pairAgainOption,
	pairRetryOptions,
} from "../../db/pair-retry-access";
import { pairReplacementReader, type providerStore } from "../../db/provider-store";
import { availableReviewSignerIn } from "../../db/review-signature";
import { extensionEnabled } from "../../db/runtime-installation";
import { originalWorkEnabled } from "../../db/set-retry";
import { cycleAt, readAllowedAt } from "../../db/status-cycle";
import type { CheckFetch } from "../../providers/connection-check";
import {
	type PositionedEntry,
	type ReviewedImageRequest,
	type SetEntry,
	statusTimeoutMs,
} from "../../providers/image-job";
import { matchesBillingOnly, observedResultLinks } from "../../providers/result-links";
import { currentNanoEvidence } from "../../providers/toapis/nano-evidence";
import { submitOfflineHappyWanPair } from "../../providers/toapis/video";
import type { CaptureBudget } from "../gallery/capture";
import { type BatchAuthorization, dispatchBatch } from "../queue/batch-dispatch";
import { imageDispatchCheck } from "../queue/contracts/image-dispatch";
import { needsMediaProof } from "../queue/contracts/media-input";
import {
	hasOriginalClaim,
	isProductionOriginal,
	permitsCapture,
} from "../queue/contracts/original-claim";
import {
	hasPoyoVideoClick,
	requiresSaveInputProof,
	videoInputGuard,
} from "../queue/contracts/poyo-input";
import { extensionDistinctOutput, isExtensionClaim } from "../queue/contracts/seedance-extension";
import {
	pairBindingPrefix,
	sharedClosed,
	sharedVersion,
} from "../queue/contracts/shared-video-binding";
import { sharedDistinctOutput } from "../queue/contracts/shared-video-claim";
import { isSeedanceTrialTarget, videoDispatchCheck } from "../queue/contracts/video-dispatch";
import { wanStatusProfile } from "../queue/contracts/wan-input";
import type { NanoClaim, NanoContext } from "../queue/nano-continuation";
import { checkNanoParent, dispatchNano, type NanoGrant } from "../queue/nano-dispatch";
import {
	isOriginalVideoId,
	isSharedOriginal,
	reviewIdV4,
	reviewSigner,
} from "../queue/review-signature";
import { createSubmitGate } from "../queue/submit-gate";
import type { VideoTarget } from "../queue/video";
import type { VideoDelivery } from "../video-media/download";
import { batchHistory } from "./batch-history";
import { createHistoryReader } from "./history-reader";
import { type Snapshot, summarizeSnapshot } from "./job-snapshot";
import { awaitingPrivacyHold, pendingTaskChecks, protectSubmission } from "./live-submissions";
import { retryEvidence, statusUpdate } from "./observation";
import { pairHandoffs } from "./pair-handoff";
import { pairPolling } from "./pair-polling";
import { refreshOfflinePair, unchangedPairPrior } from "./pair-status";
import { autoTrack, createPolling, readInterval, scheduleReadTimer } from "./polling";
import { jobAdapters, submitVideo } from "./providers/adapters";
import { pollCadence } from "./providers/cadence";
import { held } from "./providers/status";
import { queryHolds } from "./query-holds";
import {
	originalLinkExpiresAt,
	originalRetryUntil,
	productionDelivery,
	saveExpired,
} from "./result-window";
import { readSeedanceTrial } from "./seedance-status";
import { type ProFixture, submitSeedanceTrial } from "./seedance-submit";
import { isActive, jobSummaryState, recoverableSavePause } from "./state";

export type { JobSummary } from "./summary";

/** A set's delivered entries by position (multi-output image sets spec). */
export type SetDelivery = { set: readonly SetEntry[]; taskId?: string };
export type PositionedDelivery = {
	layers: readonly PositionedEntry[];
	owner?: ReturnType<typeof deliveryIdentity>;
};
/** Server memory only. Recheck job, task and link age before each retrieval. */
export type OriginalDelivery = Readonly<{
	jobId: string;
	taskId: string;
	observedAt: number;
	expiresAt?: number;
	url: string;
	fallback: null;
}>;
export type ResultDelivery =
	| OriginalDelivery
	| (VideoDelivery & {
			taskId?: string;
			expiresAt?: number;
			extension?: ReturnType<typeof deliveryIdentity>;
			guardedInput?: ReturnType<typeof deliveryIdentity>;
	  })
	| SetDelivery
	| PositionedDelivery;

/** What a status read for automatic Save found (D9). `failed` ends in Download failed. */
export type SaveRead =
	| { kind: "delivered"; delivery: ResultDelivery }
	| { kind: "cooldown"; until: number }
	| { kind: "paused"; note: StatusNote }
	| { kind: "expired" }
	| { kind: "failed" };

/**
 * Hands a completed result to automatic Save: a first completion's intent with its link, or a
 * pending intent that resumes with any link. A link-less first completion already holds Download failed.
 */
export type DeliveryHandoff = (id: string, delivery: ResultDelivery | null) => unknown;

type JobCredentials = Pick<ReturnType<typeof providerStore>, "credential" | "jobReadability">;
type TrackingDependencies = {
	offlinePro?: ProFixture;
	offlinePair?: {
		scheduleExpiry?: typeof scheduleReadTimer;
		statusTimer?: typeof scheduleReadTimer;
		enabled: () => boolean;
		respond: (body: unknown) => Response | Promise<Response>;
		status?: (taskId: string) => Response | Promise<Response>;
		wake?: (id: string) => void;
	};
	captureLimits?: CaptureBudget;
	fetch?: CheckFetch;
	now?: () => number;
	random?: () => number;
	sleep?: (delay: number) => Promise<void>;
	scheduleRead?: typeof scheduleReadTimer;
	onDelivery?: DeliveryHandoff;
	onResultLinksChanged?: () => void;
	commitUnreadable?: StatusCommit;
};
type RecoveryScan = { time: number; onRollback: () => void };
type ReadPurpose = "status" | "retry" | "pair-recovery" | { attempt?: string };
/** A status read that ran, with any usable result link, or none when it was not allowed. */
type Observed = { delivery: ResultDelivery | null; job: ImageJob; statusOnly: boolean } | null;

function ownsAttempt(job: ImageJob, attempt?: string): attempt is string {
	return (
		!!attempt &&
		job.state === "completed" &&
		job.save_attempt === attempt &&
		job.save_hold === null &&
		job.save_due !== null
	);
}

// A refused automatic Save read can try again after the query gate's span.
const saveReadRetryMs = 1_000;

export function createJobTracking(
	installation: Installation,
	credentials: JobCredentials,
	{
		captureLimits,
		fetch: read,
		offlinePair,
		offlinePro,
		now = Date.now,
		random = Math.random,
		sleep = (delay) => new Promise((resolve) => setTimeout(resolve, delay).unref()),
		scheduleRead = scheduleReadTimer,
		commitUnreadable,
		onDelivery,
		onResultLinksChanged,
	}: TrackingDependencies = {},
) {
	const store = imageJobStore(installation, now);
	const batches = imageBatchStore(installation);
	const gatedSend = createSubmitGate(installation, now, random);
	const adapters = jobAdapters(installation, read);
	const polling = createPolling(now, scheduleRead, (id) => readStatus(id, true, false));
	function downloadClosed(job: ImageJob) {
		return sharedClosed(job) || (isExtensionClaim(job) && !extensionEnabled(installation));
	}
	function statusClosed(job: ImageJob) {
		return jobStatusClosed(job, extensionEnabled(installation));
	}
	function schedule(job: ImageJob) {
		if (!statusClosed(job)) polling.schedule(job);
	}
	// An open Pro trial has its own reader and timer. A posted Refresh cannot reach either.
	const trials = createPolling(now, scheduleRead, (id) => supervise(checkTrial(id)));
	async function checkTrial(id: string) {
		const job = await store.get(id);
		if (closed || !offlinePro || !job || !isOpenProTrial(job)) return;
		const read = await readSeedanceTrial(
			{
				installation,
				fixture: offlinePro,
				closed: () => closed,
				credential: originalCredential,
				now,
				random,
				holdQuery,
				deliver: (file) => handOff(id, file),
				completed: () => onResultLinksChanged?.(),
			},
			job,
		);
		if (read === "refused") return;
		const latest = await store.get(id);
		if (latest) scheduleTrial(latest, read === "sent" ? undefined : read.later);
	}
	function scheduleTrial(job: ImageJob, earliest?: number) {
		if (offlinePro && isOpenProTrial(job)) trials.schedule(job, earliest);
	}
	const inFlight = new Map<string, Promise<Observed | "save-cancelled">>();
	const holdQuery = queryHolds();
	let start: Promise<void> | undefined;
	let closed = false;
	// close() ends every dispatch sleep at once. Each sender checks `closed` after waking.
	const shutdown = Promise.withResolvers<void>();
	function pause(delay: number, signal?: AbortSignal) {
		if (!signal) return Promise.race([sleep(delay), shutdown.promise]);
		// The file queue can close before Jobs. Wake without waiting out parent read spacing.
		if (signal.aborted) return Promise.resolve();
		const stopped = Promise.withResolvers<void>();
		const wake = () => stopped.resolve();
		signal.addEventListener("abort", wake, { once: true });
		return Promise.race([sleep(delay), stopped.promise]).finally(() =>
			signal.removeEventListener("abort", wake),
		);
	}

	/** No automatic read now: the job is in a pause between spans, or its reads have ended (G13e). */
	function ended(job: ImageJob) {
		return cycleAt(cycleSpan(job), now())?.open !== true;
	}

	function originalCredential(job: ImageJob, connection?: Pick<StudioDatabase, "get">) {
		return credentials.credential(
			job.provider,
			job.revision,
			jobCredentialAccess(job),
			"job",
			connection,
		);
	}

	async function readableToapisJob(job: ImageJob, connection?: Pick<StudioDatabase, "get">) {
		const credential = await originalCredential(job, connection);
		return (
			!!credential?.key &&
			credential.origin === toapisOrigin &&
			credential.revision === job.revision
		);
	}

	/** One local lookup per Jobs page. Never return the provider task or a result URL. */
	async function nanoTargets(ids: string[]) {
		const targets = new Map<
			string,
			{ operation: ImageJob["operation"]; cutoff: number; pending: boolean; checking: boolean }
		>();
		if (!ids.length || !currentNanoEvidence()) return targets;
		return installation.use(async (db) => {
			const readable = new Map<number, boolean>();
			for (const id of ids) {
				if (!reviewIdV4.test(id)) continue;
				const parent = await nanoParentIn(db, id, now());
				if (!parent) continue;
				const { job, cutoff, reservation } = parent;
				if (!readable.has(job.revision))
					readable.set(job.revision, await readableToapisJob(job, db));
				if (!readable.get(job.revision) || now() >= cutoff) continue;
				targets.set(id, {
					operation: job.operation,
					cutoff,
					pending: !!reservation,
					// A lost answer can leave a permanent hold after restart. Don't poll it forever.
					checking: !!reservation && dispatches.size > 0,
				});
			}
			return targets;
		});
	}

	const handoffs = offlinePair?.status
		? pairHandoffs(
				installation,
				() => offlinePair.enabled(),
				() => closed,
				now,
				readableToapisJob,
				offlinePair.scheduleExpiry ?? scheduleReadTimer,
				offlinePair.wake,
			)
		: undefined;

	const pairTimers =
		offlinePair?.statusTimer && offlinePair.status && handoffs
			? pairPolling<Observed>(
					installation,
					now,
					offlinePair.statusTimer,
					() => !closed && offlinePair.enabled(),
					supervise,
					inFlight,
					store.get,
					readableToapisJob,
					async (job, since, clock, live, sent) => {
						const respond = offlinePair.status;
						if (!respond) return;
						const changed = await refreshOfflinePair(
							installation,
							job,
							(task) => {
								sent();
								return respond(task);
							},
							live,
							clock,
							random,
							holdQuery,
							{ since, readable: (db) => readableToapisJob(job, db).catch(() => false) },
							handoffs.committed,
							{ kind: "automatic" },
						);
						if (changed) onResultLinksChanged?.();
					},
				)
			: undefined;

	async function afterBalance(job: ImageJob) {
		if (!job.wallet_open || job.provider !== "poyo") return;
		// Defense in depth. Rejected and settled trials close their wallets elsewhere. Never read a trial balance here.
		if (sharedVersion(job.binding) === 6) {
			await store.finishWallet(job, null, now());
			return;
		}
		const key = (await originalCredential(job))?.key;
		const reviewed = isProductionOriginal(job.id);
		const balance =
			key &&
			(!reviewed || (await store.currentStatus(job, "wallet"))) &&
			job.wallet_finish_by !== null &&
			now() < job.wallet_finish_by
				? await adapters.poyo.image.balance(key)
				: null;
		await store.finishWallet(reviewed ? job : job.id, balance, now());
	}

	// Save receives only this transient handoff. It never uses the private Jobs copy.
	function handOff(id: string, delivery: ResultDelivery | null) {
		if (closed || !onDelivery) return;
		queueMicrotask(() => {
			try {
				void Promise.resolve(onDelivery(id, delivery)).catch(() => {});
			} catch {}
		});
	}

	async function observe(
		id: string,
		automatic: boolean,
		lookup: boolean,
		purpose?: ReadPurpose,
		scan?: RecoveryScan,
	): Promise<Observed> {
		const save = typeof purpose === "object" ? purpose : undefined;
		const job = await store.get(id);
		if (
			job?.binding?.startsWith(pairBindingPrefix) &&
			offlinePair?.status &&
			isSharedOriginal(id)
		) {
			if (
				closed ||
				automatic ||
				lookup ||
				(purpose !== "status" && purpose !== "pair-recovery") ||
				!job.task_id ||
				job.provider !== "toapis" ||
				!offlinePair.enabled()
			)
				return null;
			const eligible = purpose === "pair-recovery" ? handoffs?.reopened : undefined;
			if (purpose === "pair-recovery" && !eligible?.has(id)) return null;
			// A refused or unsent recovery keeps its clock floor until dispatch.
			const pairTime = () => {
				const time = now();
				const floor = eligible?.get(id);
				if (!eligible || floor === undefined) return time;
				if (!Number.isSafeInteger(time) || time < Math.max(floor, scan?.time ?? 0)) {
					scan?.onRollback();
					return NaN;
				}
				eligible.set(id, time);
				return time;
			};
			const time = pairTime();
			if (!Number.isSafeInteger(time) || readAllowedAt(job) > time) return null;
			if (await readableToapisJob(job)) {
				const expiryChanged = await refreshOfflinePair(
					installation,
					job,
					offlinePair.status,
					() => !closed && offlinePair.enabled(),
					pairTime,
					random,
					holdQuery,
					{ since: time, readable: (db) => readableToapisJob(job, db) },
					handoffs?.committed,
					eligible && handoffs
						? { kind: "recovery", take: (snapshot) => handoffs.take(id, snapshot) }
						: undefined,
				);
				if (expiryChanged) onResultLinksChanged?.();
			}
			return null;
		}
		if (
			closed ||
			!job ||
			purpose === "pair-recovery" ||
			statusClosed(job) ||
			(lookup ? !canLookupSubmission(job) : !hasModelHandoff(job) || !job.task_id) ||
			readAllowedAt(job) > now()
		)
			return null;
		if (automatic && (!autoTrack(job) || ended(job))) return null;

		const credential = await originalCredential(job);
		if (closed) return null;
		const observeTask = credential?.key ? adapters[job.provider].statusReader(credential) : null;
		if (!observeTask) {
			if (purpose !== "status" || job.state !== "completed")
				await store.recordMissingCredential(id);
			return null;
		}

		const token = crypto.randomUUID();
		// The durable reservation covers a read interrupted by a restart before its cooldown is known.
		const holdMs =
			statusTimeoutMs + pollCadence[job.provider].initial + pollCadence[job.provider].jitter;
		let reservedAt = now();
		const reserved = await store.reserveRead(
			id,
			token,
			() => (reservedAt = now()),
			holdMs,
			automatic,
			lookup ? job : undefined,
			save?.attempt,
		);
		if (closed || !reserved) return null;
		// A Jobs form can outlive the transition to completed. Only an explicit
		// download action may resume a paused Save after that transition.
		let linksOnly = purpose === "status" && reserved.state === "completed";
		// The span open when an automatic read was reserved bounds its ordinary delay, even if the
		// read ends later. Refresh, Check submission and Save reads keep their own interval.
		const cycle = automatic ? cycleAt(cycleSpan(reserved), reservedAt) : null;
		const closesAt = cycle?.open ? cycle.closesAt : Infinity;
		// Explicit Retry recovers the same extension Save as the worker.
		// Neither can extend the original delivery window.
		const extension = isExtensionRead(reserved);
		const saveDeadline =
			(save || (extension && purpose === "retry")) && isVideoJob(reserved)
				? reserved.expires_at
				: null;
		if ((automatic && ended(reserved)) || (saveDeadline !== null && saveDeadline <= now())) {
			await store.releaseUnread(id, token, job.next_read_at ?? now() + holdMs);
			return null;
		}

		// Refresh and automatic polling can reach the provider before Save gets a handoff.
		const reviewed = hasOriginalClaim(reserved);
		const production = isProductionOriginal(id);
		const trialAllowed =
			!reviewed ||
			production ||
			(isVideoJob(reserved) && hasPoyoVideoClick(reserved)) ||
			// The Wan adapter validates the read contract independently of delivery markers.
			wanStatusProfile(reserved) !== undefined ||
			(await permitsCapture(reserved, captureLimits, () => reviewSigner(installation)));
		const checkOutput = extension
			? extensionDistinctOutput
			: isSharedOriginal(id)
				? sharedDistinctOutput
				: undefined;
		const distinctOutput = checkOutput?.(reserved, await installation.use(availableReviewSignerIn));
		// A lost credential, replaced task or cancelled Save invalidates this reservation.
		// It says nothing about whether the original contract is supported.
		const current =
			reviewed || extension || linksOnly || lookup
				? await store.currentRead(reserved, token)
				: { ...reserved, authorized: true };
		const guardedImage = reviewed && !isVideoJob(reserved);
		// Expired links stop Save. Refresh and polling still record status and billing.
		const at = now();
		if (
			!current ||
			reserved.provider !== job.provider ||
			((save || purpose === "retry") && downloadClosed(reserved)) ||
			reserved.revision !== credential?.revision ||
			reserved.task_id !== job.task_id ||
			(linksOnly && closed) ||
			(production &&
				(closed ||
					(save && (!ownsAttempt(reserved, save.attempt) || at >= originalRetryUntil(current))) ||
					(automatic && ended(reserved)))) ||
			(save?.attempt !== undefined && current.save_attempt !== save.attempt) ||
			(save && (saveExpired(reserved, at) || saveExpired(current, at)))
		) {
			await store.releaseUnread(id, token, job.next_read_at ?? reservedAt);
			return null;
		}
		let observation: Awaited<ReturnType<typeof observeTask>> = held;
		if (trialAllowed && current.authorized) {
			if (isSharedOriginal(id)) {
				if (distinctOutput) observation = await observeTask(reserved, { distinctOutput });
			} else if (!extension) observation = await observeTask(reserved);
			// A measured extension has no generic reader. Only the authenticated
			// claim, task and reservation can select this status contract.
			else if (
				distinctOutput &&
				job.provider === "toapis" &&
				credential?.origin === toapisOrigin &&
				credential.revision === reserved.revision
			) {
				observation = await adapters.toapis.video.status(
					{ key: credential.key, origin: credential.origin },
					reserved.business_id,
					reserved.task_id,
					reserved.model,
					{ strictMp4: "seedance-extension", distinctOutput },
				);
			}
		}
		const finished = now();
		const interval = readInterval(reserved, random);
		const queryAfter = holdQuery(reserved.provider, observation, finished, interval);
		const taskId = reserved.task_id ?? (lookup ? observation.taskId : null);
		const expected = taskId && { provider: reserved.provider, model: reserved.model, taskId };
		const billingOnly = !!expected && matchesBillingOnly(observation, expected);
		// A billing-only reply cannot extend the prior link. Classify Retry
		// against that deadline even if it passed while the read was in flight.
		// Shared originals also keep the earliest task expiry through the first handoff.
		const deadline =
			isSharedOriginal(id) || (purpose === "retry" && billingOnly)
				? reserved.expires_at
				: saveDeadline;
		const { update, resultUrl, resultSet, positionedLayers } = statusUpdate(
			reserved,
			deadline !== null &&
				observation.kind === "observed" &&
				observation.expiresAt !== null &&
				observation.expiresAt > deadline
				? { ...observation, expiresAt: deadline }
				: observation,
			finished,
			interval,
			closesAt,
		);
		const retry =
			automatic && reserved.retry_state
				? retryEvidence(reserved, observation, update.billing, finished, random)
				: null;
		const origin = reserved.provider === "poyo" ? "https://api.poyo.ai" : credential?.origin;
		// Seal an empty first completion so a later valid link has authenticated
		// history. A rejected Refresh must leave existing links and deadlines alone.
		let resultLinks =
			origin && expected && update.completedObservation && update.state === "completed"
				? observedResultLinks(observation, expected)
				: null;
		if (billingOnly && update.completedObservation && update.state === "completed") {
			// A receipt echo on Refresh cannot cancel an existing Save. Recovery
			// and Retry still need to stop when they cannot obtain a distinct file.
			if (extension && purpose === undefined && reserved.state === "completed") linksOnly = true;
			resultLinks = reserved.completion_seen ? null : (resultLinks ?? []);
		}
		// Save can accept a video that Jobs declines to retain. The URL still
		// carries the expiry from this read, even if the stored clock stays put.
		const deliveryExpiry = update.expiresAt;
		// An unsupported result already stops Save. Recovery and Retry download
		// must honor an expiry even before a new transfer has an attempt ID.
		const shortensTransfer =
			billingOnly &&
			!linksOnly &&
			update.saveHold !== "unsupported" &&
			deliveryExpiry !== null &&
			(save || purpose === "retry" ? deliveryExpiry <= finished : reserved.save_attempt !== null) &&
			(reserved.expires_at === null || deliveryExpiry < reserved.expires_at);
		if (
			reserved.provider === "toapis" &&
			reserved.state === "completed" &&
			update.completedObservation &&
			resultLinks === null &&
			!shortensTransfer
		)
			update.expiresAt = reserved.expires_at;
		const recorded = await store.recordStatus(
			reserved,
			token,
			finished,
			{
				...update,
				linksOnly,
				retryDownload: purpose === "retry",
				billingOnly,
				result:
					origin && resultLinks
						? {
								origin,
								links: resultLinks.filter((link) => link.state === "available"),
								gaps: resultLinks.filter((link) => link.state !== "available"),
								...(observation.kind === "observed" &&
									observation.returnedBackup && { returnedBackup: true as const }),
							}
						: undefined,
				statusOnly: production && saveExpired(reserved, finished),
				originalLinkDeadline:
					production && resultUrl
						? originalLinkExpiresAt({ ...reserved, expires_at: update.expiresAt }, finished)
						: undefined,
				reviewed,
				retry,
				lookup,
				progress: observation.progress,
				recoveredTask: lookup ? observation.taskId : undefined,
				queryAfter,
			},
			reserved.provider === "toapis" &&
				reserved.file_owner &&
				update.state === "failed" &&
				update.failureReason === "reference_media_unreadable"
				? commitUnreadable
				: undefined,
		);

		if (!recorded) {
			if (lookup && observation.taskId) await store.identityConflict(id, observation.taskId);
			return null;
		}
		// Even an empty completion can shorten retention. Save never waits for cleanup.
		if (resultLinks) onResultLinksChanged?.();
		const { job: saved, armed, pending, resumed, stoppedSet } = recorded;
		// A settlement poll can still detect conflicting billing. It owns no Save handoff.
		if (linksOnly || (automatic && reserved.state === "completed")) {
			if (stoppedSet || (isSharedOriginal(id) && saved.expires_at !== reserved.expires_at))
				handOff(id, null);
			return { delivery: null, job: saved, statusOnly: true };
		}
		// Recheck the input proof on every protected transfer. Bind the status
		// reservation without retaining a closure over the old signer.
		const guardedInput = resultUrl && videoInputGuard(reserved, undefined);
		// A successful lookup records the first task ID and moves an uncertain file job on.
		// Preserve the rest of the reservation.
		const recovered =
			guardedInput && lookup && (isExtMediaJob(reserved) || needsMediaProof(reserved));
		if (recovered && (!observation.taskId || observation.taskId !== saved.task_id)) return null;
		const expiresAt =
			deliveryExpiry !== null && (saved.expires_at === null || deliveryExpiry < saved.expires_at)
				? deliveryExpiry
				: saved.expires_at;
		const result: ResultDelivery | null = production
			? productionDelivery(saved, resultUrl, finished, now())
			: positionedLayers
				? { layers: positionedLayers, owner: deliveryIdentity(saved) }
				: resultSet
					? { set: resultSet, ...(reviewed && saved.task_id && { taskId: saved.task_id }) }
					: resultUrl
						? {
								url: resultUrl,
								fallback: observation.fallback ?? null,
								...(guardedInput
									? {
											guardedInput: deliveryIdentity(
												recovered
													? { ...reserved, task_id: saved.task_id, file_phase: saved.file_phase }
													: reserved,
											),
										}
									: observation.distinctOutput && { distinctOutput: observation.distinctOutput }),
								...(extension && { extension: deliveryIdentity(saved) }),
								...(reviewed && saved.task_id && { taskId: saved.task_id }),
								...(isVideoJob(saved) && expiresAt !== null && { expiresAt }),
							}
						: null;
		// The reservation binds the previous cutoff through recordStatus. A
		// Refresh after the first signed video URL is status-only, even for a Save sharing
		// its read. Only D9 recovery can replace a link lost on restart.
		const statusOnly =
			!save &&
			!(purpose === "retry" && resumed) &&
			isOriginalVideoId(id) &&
			reserved.save_outcome !== null &&
			result !== null;
		const delivery = statusOnly || (guardedImage && saveExpired(saved, now())) ? null : result;
		// A stopped set loses its timer. Wake local verification without a provider link.
		if (stoppedSet) handOff(id, null);
		// A null wake preserves the cached URL or schedules gated recovery.
		else if (!save && production) {
			if (delivery && (armed || resumed)) handOff(id, delivery);
			// A paused worker must also wake to offer Retry after the original link expired.
			else if (resumed && (statusOnly || now() >= originalRetryUntil(saved))) handOff(id, null);
		} else if (!save && (armed || (pending && (delivery || resumed)))) handOff(id, delivery);
		if (isActive(reserved) && (saved.state === "completed" || saved.state === "failed"))
			await finishBalance(saved);
		return { delivery, job: saved, statusOnly };
	}

	function readStatus(
		id: string,
		automatic: boolean,
		lookup: boolean,
		purpose?: ReadPurpose,
		key = id,
		scan?: RecoveryScan,
	) {
		const active = inFlight.get(key);
		if (active) return active;
		const operation = observe(id, automatic, lookup, purpose, scan)
			.then(async (observed) => {
				// A scheduled settlement poll may have joined this read and consumed its timer.
				const save = typeof purpose === "object" ? purpose : undefined;
				const job = await store.get(id);
				if (job) schedule(job);
				if (purpose === "pair-recovery" && handoffs?.reopened.has(id))
					return "save-cancelled" as const;
				if (!observed && save?.attempt !== undefined && job?.save_attempt !== save.attempt)
					return "save-cancelled" as const;
				return observed;
			})
			.finally(() => inFlight.delete(key));
		inFlight.set(key, operation);
		return operation;
	}

	async function refreshStatus(id: string, purpose?: "status" | "retry") {
		// Pair status has a fixture-only reader. An ordinary lookup or a
		// disabled Save cannot satisfy that explicit Refresh.
		const key =
			purpose === "status" &&
			offlinePair?.status &&
			isSharedOriginal(id) &&
			(await store.get(id))?.binding?.startsWith(pairBindingPrefix)
				? `pair:${id}`
				: id;
		// A cancelled Save or an unsent recovery cannot satisfy a manual Refresh.
		while (!closed) {
			const shared = inFlight.get(key);
			if (!shared) break;
			const result = await shared;
			if (result !== "save-cancelled") return result;
			if (key === id || !pairTimers) break;
		}
		if (closed) return null;
		try {
			const result = await readStatus(id, false, false, purpose, key);
			return result === "save-cancelled" ? null : result;
		} finally {
			if (key !== id && pairTimers) await pairTimers.arm(id);
		}
	}

	async function finishBatchWallet(id: string) {
		const owner = await batches.claimAfter(id, now());
		if (owner) await afterBalance(owner);
	}
	async function finishBalance(job: ImageJob) {
		if (job.batch_id) await finishBatchWallet(job.batch_id);
		else await afterBalance(job);
	}
	/**
	 * Settle an error or a shutdown before the POST as a known interruption, because recovery would
	 * call the job uncertain although nothing was sent. `reserved` is called once this dispatch holds
	 * the job, with its start, and `sent` just before the POST. Another dispatch of the same job may be
	 * sending, so settle only a job that this one holds or that nobody has started. A dispatch that is
	 * not allowed to start leaves the job as it is. The offline trials record their sends themselves.
	 */
	async function untilSent<T>(
		id: string,
		run: (sent: () => void, reserved: (at: number) => void) => Promise<T>,
		started: number | null = null,
	) {
		let unsent = true;
		let failed = true;
		try {
			const result = await run(
				() => {
					unsent = false;
				},
				(at) => {
					started = at;
				},
			);
			failed = false;
			return result;
		} finally {
			const skip = (tx: InstallationTransaction) =>
				skipImageSend(tx, id, "interrupted", now(), null, started);
			// If this write fails too, recovery treats the job as uncertain.
			if (unsent && (failed || closed))
				await installation
					.use((db) => db.transaction(skip, { behavior: "immediate" }))
					.catch(() => {});
		}
	}

	async function send(
		sent: () => void,
		id: string,
		provider: ProviderId,
		key: string,
		request: ReviewedImageRequest,
		attempt: number,
		before: boolean,
		auth?: BatchAuthorization,
		check?: ReturnType<typeof imageDispatchCheck>,
	): Promise<BatchStop | undefined> {
		if (before) await store.recordBefore(id, await adapters.poyo.image.balance(key), now());
		const deadline = auth?.deadline ?? Infinity;
		for (;;) {
			if (closed) return "interrupted";
			let retryConflict = false;
			const response = await gatedSend(
				provider,
				deadline,
				attempt,
				() => {
					sent();
					return adapters[provider].image.submit(key, request);
				},
				{
					job: id,
					allowed: async (tx) => {
						if (closed) return false;
						if (!auth) return !!check && check(tx);
						if (
							!(await tx.get(
								sql`SELECT 1 FROM image_batch WHERE id=${auth.id} AND closed_reason IS NULL
									AND EXISTS(SELECT 1 FROM image_job WHERE id=${id} AND batch_id=${auth.id} AND ${originalWorkEnabled})`,
							))
						)
							return false;
						retryConflict = attempt > 1 && !(await retryStillSupported(tx, id));
						return !retryConflict;
					},
					blocked: async (tx, reason, until) => {
						if (auth && reason === "cooldown" && until !== null && until < deadline) return;
						await skipImageSend(tx, id, retryConflict ? "retry-evidence" : reason, now(), until);
					},
				},
			);
			if ("blocked" in response) {
				if (retryConflict) return;
				if (auth && response.blocked === "cooldown" && response.until < deadline) {
					await pause(Math.max(1, response.until - now()));
					continue;
				}
				return response.blocked;
			}
			const job = await store.recordSubmission(
				id,
				response.result,
				now(),
				pollCadence[provider].initial,
				response.retryAt,
				undefined,
				check,
			);
			if (job) {
				if (job.state === "rejected") await finishBalance(job);
				schedule(job);
			}
			return response.result.kind === "rejected" ? "rejection" : undefined;
		}
	}

	// Dispatches and captures still running, so close() can wait for them before storage closes.
	const dispatches = new Set<Promise<unknown>>();
	function supervise<T>(work: Promise<T>) {
		dispatches.add(work);
		void work.then(
			() => dispatches.delete(work),
			() => dispatches.delete(work),
		);
		return work;
	}

	// Retry only a local write. A failed acknowledgement must never repeat the POST.
	let cancelHoldRetry: (() => void) | undefined;
	function scheduleHoldRetry() {
		if (closed || cancelHoldRetry) return;
		cancelHoldRetry = scheduleRead(async () => {
			cancelHoldRetry = undefined;
			if (closed) return;
			if (!(await supervise(retryTaskHolds(installation, now())))) scheduleHoldRetry();
		}, 30_000);
	}

	async function summarize(snapshot: Snapshot) {
		const readable = snapshot.jobs.some(
			(job) => (hasModelHandoff(job) && job.task_id) || canLookupSubmission(job),
		)
			? await credentials.jobReadability()
			: () => false;
		return installation.use((tx) =>
			summarizeSnapshot(tx, snapshot, readable, now(), extensionEnabled(installation)),
		);
	}

	const runners = {
		async dispatchVideo(
			sent: () => void,
			reserved: (at: number) => void,
			id: string,
			key: string,
			request: VideoTarget,
			proof?: string,
		) {
			const target = structuredClone(request);
			const { provider } = target;
			const started = now();
			const pair: PairDispatch | undefined =
				offlinePair && target.provider === "toapis" && target.body.return_last_frame === true
					? {
							key,
							target,
							proof,
							started,
							latest: started,
							enabled: () => !closed && offlinePair.enabled(),
						}
					: undefined;
			if (target.provider === "poyo" && isSharedOriginal(id) && isSeedanceTrialTarget(target)) {
				if (closed) return;
				sent();
				const trial = await submitSeedanceTrial(
					{
						installation,
						store,
						gate: gatedSend,
						fixture: offlinePro,
						closed: () => closed,
						credential: originalCredential,
						now,
					},
					id,
					key,
					target,
					started,
					proof,
				);
				if (trial) scheduleTrial(trial);
				return;
			}
			const check = videoDispatchCheck(id, key, target, started, captureLimits, proof);
			if (pair) sent();
			const current = async (tx: InstallationTransaction, time?: number, sealed = false) =>
				pair
					? pairAllowed(tx, id, pair, started, time ?? now())
					: !closed &&
						(await check(tx, sealed)) &&
						!!(await tx.get(
							sql`SELECT 1 FROM image_job j JOIN provider_credential c ON c.provider=j.provider AND c.revision=j.revision WHERE j.id=${id} AND j.state='submitting' AND c.ciphertext IS NOT NULL AND j.submission_recorded_at IS NULL`,
						));
			const production = isOriginalVideoId(id);
			if (
				closed ||
				!(await store.beginDispatch(id, provider, started, production ? current : check, pair))
			)
				return;
			reserved(started);
			using _privacy =
				target.provider === "toapis" && target.checkTaskPrivacy
					? protectSubmission(installation.id, id)
					: null;
			if (provider === "poyo")
				await store.recordBefore(
					id,
					await adapters.poyo.image.balance(key),
					now(),
					production ? current : undefined,
				);
			const response = await gatedSend(
				provider,
				Infinity,
				1,
				() => {
					sent();
					return pair && offlinePair
						? submitOfflineHappyWanPair(pair.target.body, offlinePair.respond)
						: submitVideo(
								adapters,
								key,
								target,
								isSharedOriginal(id)
									? "shared-single-video-v1"
									: production
										? "h3-max-production-v1"
										: undefined,
							);
				},
				{
					job: id,
					offlineHandoff: pair
						? {
								pair,
								ready: (time) => {
									if (!pair.enabled() || pair.checkedAt === undefined) return false;
									if (!validPairTime(pair, time) || !isFresh(pair.checkedAt, time)) return false;
									pair.latest = time;
									return true;
								},
							}
						: undefined,
					allowed: (tx, time) => current(tx, time, true),
					// An unsent job closes its wallet interval without an after-read.
					blocked: (tx, reason, until) => {
						const time = now();
						return skipImageSend(
							tx,
							id,
							reason,
							pair && !validPairTime(pair, time) ? pair.latest : time,
							until,
						);
					},
				},
			);
			if ("blocked" in response) return;
			const { result } = response;
			const withheld = result.kind === "unknown" && result.reason === "private-task-id";
			let job: ImageJob | undefined;
			try {
				job = await store.recordSubmission(
					id,
					result,
					pair ? response.finished : now(),
					pollCadence[provider].initial,
					response.retryAt,
					undefined,
					check,
					pair,
				);
			} finally {
				// Keep the fence through draft release, even if the hold itself was saved.
				if (withheld) {
					_privacy?.withhold();
					scheduleHoldRetry();
				}
			}
			if (pair) {
				if (job?.task_id && pairTimers) await pairTimers.start(job);
				return;
			}
			if (job) {
				if (job.state === "rejected") await finishBalance(job);
				schedule(job);
			} else if (provider === "toapis" && result.kind === "accepted")
				await store.identityConflict(id, result.taskId);
		},
	};

	async function dispatchAll(auth: BatchAuthorization) {
		let reason: BatchStop = "interrupted";
		try {
			reason = await dispatchBatch(
				auth,
				batches,
				(id, attempt, before, started) =>
					untilSent(
						id,
						(sent) => send(sent, id, auth.provider, auth.key, auth.request, attempt, before, auth),
						started,
					),
				now,
				pause,
				() => closed,
			);
		} catch (error) {
			auth.reportInterruption?.();
			throw error;
		} finally {
			if (!closed) {
				await batches.close(auth.id, reason, now());
				await finishBatchWallet(auth.id);
			}
		}
	}

	// Own the same per-job slot as Refresh and recovery. A stale click
	// cannot join an earlier read and turn its result into a new transfer.
	async function retryPair(
		action: PairRetryAction | PairAgainAction,
		signal: AbortSignal,
		live: () => boolean = () => true,
	) {
		action = { ...action };
		const { id } = action;
		const key = `pair:${id}`;
		const enabled = () => !!offlinePair?.enabled() && !closed && !signal.aborted && live();
		if (!handoffs || !offlinePair?.status || !enabled() || inFlight.has(key)) return false;
		const respond = offlinePair.status;
		const since = now();
		if (!Number.isSafeInteger(since) || since < 0) return false;
		let checked = false;
		let sent = false;
		const run = async () => {
			const job = await store.get(id);
			if (!job || !enabled() || since < (job.updated_at ?? job.submission_recorded_at ?? Infinity))
				return "save-cancelled" as const;
			const changed = await refreshOfflinePair(
				installation,
				job,
				(task) => {
					sent = true;
					return respond(task);
				},
				enabled,
				now,
				random,
				holdQuery,
				{ since, readable: (db) => readableToapisJob(job, db) },
				handoffs.committed,
				{
					kind: "action",
					action,
					discard: () => handoffs.discard(id),
					checked: () => {
						checked = true;
					},
				},
			);
			if (changed) onResultLinksChanged?.();
			return sent ? null : ("save-cancelled" as const);
		};
		const operation = run().finally(() => inFlight.delete(key));
		inFlight.set(key, operation);
		await operation;
		return checked;
	}
	const recoverPair = handoffs
		? async (id: string, scan?: RecoveryScan) => {
				if (handoffs.reopened.has(id) && handoffs.enabled())
					await readStatus(id, false, false, "pair-recovery", `pair:${id}`, scan);
			}
		: undefined;
	const capture = handoffs?.capture;
	const stopCapture = new AbortController();
	const capturePair: typeof capture =
		capture &&
		((claim, transport, signal, ...rest) => {
			// Even after close, a claimed writer must release both reservations.
			// The aborted signal prevents it from starting a transfer.
			const stop = signal ? AbortSignal.any([signal, stopCapture.signal]) : stopCapture.signal;
			return supervise(capture(claim, transport, stop, ...rest));
		});
	return {
		retryPair: handoffs ? retryPair : undefined,
		pairAgainOption: handoffs
			? async (id: string, digest: string) => {
					if (closed || !handoffs.enabled()) return;
					const option = await installation.use((db) =>
						db.transaction((tx) => pairAgainOption(tx, id, digest, now(), readableToapisJob)),
					);
					if (closed || !handoffs.enabled() || !option) return;
					if (inFlight.has(`pair:${id}`)) {
						delete option.signature;
						option.delay = "pending";
					}
					return option;
				}
			: undefined,
		pairRetryOptions: handoffs
			? async (id: string, digest: string) => {
					if (closed || !handoffs.enabled()) return [];
					const options = await installation.use((db) =>
						db.transaction((tx) =>
							pairRetryOptions(tx, id, digest, now(), readableToapisJob, (member) =>
								unchangedPairPrior(installation, member),
							),
						),
					);
					if (closed || !handoffs.enabled()) return [];
					if (inFlight.has(`pair:${id}`)) {
						for (const option of options) {
							delete option.signature;
							option.delay = "pending";
						}
					}
					return options;
				}
			: undefined,
		startPair: handoffs?.start,
		capturePair,
		recoverPair,
		pairWorker:
			handoffs && capturePair && recoverPair
				? {
						enabled: handoffs.enabled,
						reading: (id: string) => inFlight.has(`pair:${id}`),
						readable: readableToapisJob,
						readableReplacement: pairReplacementReader(installation),
						bind: handoffs.bind,
						available: handoffs.available,
						cleanupSnapshot: handoffs.cleanupSnapshot,
						clockFloor: handoffs.clockFloor,
						ready: handoffs.ready,
						discard: handoffs.discard,
						clear: handoffs.clear,
						capture: capturePair,
						recover: recoverPair,
						pendingRead: async (id: string) => handoffs.reopened.has(id) && handoffs.enabled(),
					}
				: undefined,
		dispatchVideo: (id: string, ...rest: [key: string, request: VideoTarget, proof?: string]) =>
			supervise(untilSent(id, (...marks) => runners.dispatchVideo(...marks, id, ...rest))),
		/** Track a job a file dispatcher recorded, as Queue does for its own submissions. */
		schedule: (job: ImageJob) => schedule(job),
		async lookup(id: string) {
			await readStatus(id, false, true);
		},
		/**
		 * One status read on behalf of automatic Save, under the same cooldown, provider gate
		 * and key as Refresh. It never submits and hands nothing over itself.
		 */
		async readForSave(id: string, attempt?: string): Promise<SaveRead> {
			const blocker = async (): Promise<SaveRead | null> => {
				const job = await store.get(id);
				if (job?.state !== "completed") return { kind: "failed" };
				if (downloadClosed(job)) return { kind: "paused", note: "held-contract" };
				if (saveExpired(job, now())) return { kind: "expired" };
				// A paused original video read already released this attempt in recordStatus.
				const released =
					isOriginalVideoId(id) &&
					job.save_attempt === null &&
					job.save_due !== null &&
					isReadPaused(job.pause_reason);
				if (
					isProductionOriginal(id) &&
					((!released && !ownsAttempt(job, attempt)) || now() >= originalRetryUntil(job))
				)
					return { kind: "failed" };
				if (isReadPaused(job.pause_reason)) return { kind: "paused", note: job.pause_reason };
				if (!(await credentials.jobReadability())(job))
					return { kind: "paused", note: "credential-changed" };
				const until = job.next_read_at ?? 0;
				return until > now() ? { kind: "cooldown", until } : null;
			};
			// A read already in flight (Refresh or polling) is shared, as for any other reader.
			const before = inFlight.has(id) ? null : await blocker();
			const sharing = inFlight.get(id);
			if (before && !sharing) return before;
			// Shutdown: give the attempt back without a try.
			if (closed) return { kind: "cooldown", until: now() };
			const observed = await (sharing ?? readStatus(id, false, false, { attempt }));
			if (observed === "save-cancelled") return { kind: "cooldown", until: now() };
			if (observed?.delivery) {
				const { delivery, job } = observed;
				if (isProductionOriginal(id)) {
					// Even when sharing Refresh, require the same authenticated row
					// and Save attempt at observation and again after the key check.
					if (!ownsAttempt(job, attempt) || !("jobId" in delivery)) return { kind: "failed" };
					if (!(await credentials.jobReadability())(job))
						return { kind: "paused", note: "credential-changed" };
					if (!(await store.currentStatus(job, { attempt }))) return { kind: "failed" };
					if (saveExpired(job, now())) return { kind: "expired" };
					if (now() >= originalLinkExpiresAt(job, delivery.observedAt)) return { kind: "failed" };
				}
				return { kind: "delivered", delivery };
			}
			const after = await blocker();
			// A read that ran without a usable link fails, even inside its new cooldown.
			if (observed && !observed.statusOnly)
				return !after || after.kind === "cooldown" ? { kind: "failed" } : after;
			// A refused read or a shared status-only Refresh leaves Save waiting without a try.
			return after ?? { kind: "cooldown", until: now() + saveReadRetryMs };
		},
		dispatch: (
			id: string,
			provider: ProviderId,
			key: string,
			request: ReviewedImageRequest,
			proof?: string,
		) =>
			supervise(
				untilSent(id, async (sent, reserved) => {
					const wire = structuredClone(request);
					const started = now();
					const check = imageDispatchCheck(id, provider, key, wire, started, captureLimits, proof);
					if (closed || !(await store.beginDispatch(id, provider, started, check))) return;
					reserved(started);
					await send(sent, id, provider, key, wire, 1, provider === "poyo", undefined, check);
				}),
			),
		checkNano: (grant: NanoGrant, deadline: number, signal: AbortSignal) =>
			supervise(
				checkNanoParent(
					installation,
					now,
					grant,
					{
						api: adapters.toapis.image,
						holdQuery,
						random,
						wait: pause,
						signal: AbortSignal.any([signal, stopCapture.signal]),
					},
					deadline,
				),
			),
		dispatchNano: (context: NanoContext, claim: NanoClaim) =>
			supervise(
				untilSent(claim.id, async (sent, reserved) => {
					const job = await dispatchNano(installation, context, claim, {
						api: adapters.toapis.image,
						holdQuery,
						random,
						wait: pause,
						signal: stopCapture.signal,
						sent,
						reserved,
					});
					if (job) schedule(job);
				}),
			),
		dispatchBatch: (auth: BatchAuthorization) => supervise(dispatchAll(auth)),
		batches: batches.list,

		resume(pairs?: Awaited<ReturnType<typeof reopenedPairs>>) {
			start ??= (async () => {
				handoffs?.resume(pairs);
				if (closed) return;
				await store.recover(now());
				if (
					pendingTaskChecks(installation.id).some((id) => awaitingPrivacyHold(installation.id, id))
				)
					scheduleHoldRetry();
				for (const job of await store.list()) {
					if (closed && pairTimers) return;
					if (pairTimers && job.binding?.startsWith(pairBindingPrefix)) await pairTimers.start(job);
					else {
						schedule(job);
						scheduleTrial(job);
					}
				}
				for (const batch of await batches.list()) await finishBatchWallet(batch.id);
			})();
			return start;
		},

		/** Stop new work, then settle every capture, dispatch and status read before storage closes. */
		async close() {
			closed = true;
			stopCapture.abort();
			handoffs?.clear();
			shutdown.resolve();
			pairTimers?.close();
			polling.close();
			trials.close();
			cancelHoldRetry?.();
			await Promise.allSettled([...dispatches, ...inFlight.values()]);
			while (dispatches.size) await Promise.allSettled(dispatches);
			return retryTaskHolds(installation, now());
		},

		...createHistoryReader(
			installation,
			credentials.jobReadability,
			now,
			handoffs?.enabled,
			pairTimers && { now, state: pairTimers.state, readable: readableToapisJob },
		),
		list: async () => summarize(await store.snapshot()),
		hasPromptClaim: store.hasPromptClaim,
		nanoTargets,
		nanoTarget: async (id: string) => (await nanoTargets([id])).get(id),
		/** Whether a job can run again, and whether it sent elements. Its saved prompt cannot tell. */
		async runAgainTarget(studio: "image" | "video", id: string, slot?: number) {
			if (slot !== undefined) {
				if (studio !== "image") return false;
				const request = await batches.request(id, slot);
				if (!request) return false;
				const history = batchHistory(
					request.batch,
					request.attempts.length ? await summarize({ jobs: request.attempts, slots: [] }) : [],
				);
				// Models with elements queue one request, so a batch never has any.
				return canRunAgain(history.requests[slot - 1].outcome) && { elements: false };
			}
			const job = await store.get(id);
			if (
				!job ||
				jobActionsClosed(job, extensionEnabled(installation)) ||
				job.batch_id !== null ||
				isVideoJob(job) !== (studio === "video") ||
				!canRunAgain(jobSummaryState(job))
			)
				return false;
			const sources = contractSources(job.contract, job.file_references, job.operation);
			return {
				elements: !!sources && "elementViews" in sources,
				...(job.binding?.startsWith(nanoBindingPrefix) && { continued: true }),
			};
		},
		async history() {
			const snapshot = await batches.history();
			const jobs = await summarize({
				jobs: snapshot.attempts,
				slots: snapshot.slots,
				ahead: snapshot.ahead,
			});
			const groups = Map.groupBy(jobs, (job) => job.batchId);
			return {
				jobs: groups.get(null) ?? [],
				batches: snapshot.batches.map((batch) => batchHistory(batch, groups.get(batch.id) ?? [])),
			};
		},

		async refreshPausedSave(id: string) {
			const job = await store.get(id);
			if (
				job?.state !== "completed" ||
				downloadClosed(job) ||
				linksClosed(job) ||
				!recoverableSavePause(job.pause_reason) ||
				job.save_attempt !== null ||
				job.save_hold !== null ||
				job.save_due === null ||
				saveExpired(job, now()) ||
				(requiresSaveInputProof(job) &&
					!videoInputGuard(job, await installation.use(availableReviewSignerIn))?.distinctOutput)
			)
				return false;
			// Retry supplies the worker’s one gated recovery read if the original
			// URL was lost on restart. A shared Jobs Refresh leaves the pause intact.
			const read = await refreshStatus(id, "retry");
			return (
				!!read &&
				read.job.save_hold === null &&
				read.job.save_due !== null &&
				!isReadPaused(read.job.pause_reason)
			);
		},

		async refresh(id: string, purpose?: "status") {
			await refreshStatus(id, purpose);
		},

		needsCredential: (provider: ProviderId) => store.needsCredential(provider, now()),
	};
}
