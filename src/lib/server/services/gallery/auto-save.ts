import { rm } from "node:fs/promises";
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { SetSave } from "../../../shared/gallery/image-set";
import { isKlingSet } from "../../../shared/gallery/kling-image-set";
import { galleryProfile, largeProfile, namedProfile } from "../../../shared/gallery/limits";
import { layerOperation } from "../../../shared/gallery/positioned-layers";
import { isExtMixedJob } from "../../../shared/media-catalog/seedance-ext";
import { permitsExtension } from "../../db/extension-read";
import { currentOriginal } from "../../db/gallery-original";
import {
	galleryStagingStore,
	imageStagingLimit,
	type StagingCharge,
	stagingWriters,
} from "../../db/gallery-staging";
import {
	type ImageJob,
	imageJobStore,
	isReadPaused,
	isVideoJob,
	returnedInputOutcome,
	type SaveHold,
} from "../../db/image-job-store";
import { deliveryIdentity } from "../../db/job-delivery";
import { blockWanRedirects, redirectExclusions } from "../../db/job-result-links";
import { scheduledRetirement } from "../../db/pair-completion";
import { pendingRemoval } from "../../db/pair-removal-receipt";
import type { BoundRetirement } from "../../db/pair-retirement";
import type { PairRetry } from "../../db/pair-retry";
import type { PairSlot, PairWriter } from "../../db/pair-staging";
import type { PairFile } from "../../db/pair-verification";
import { availableReviewSignerIn } from "../../db/review-signature";
import {
	extensionEnabled,
	type RuntimeInstallation,
	runtimeEntry,
} from "../../db/runtime-installation";
import { saveBackoff, saveIntentStore, saveTryLimit } from "../../db/save-intent";
import type { RecordEvent } from "../diagnostics/recorder";
import {
	linksExpireAt,
	originalLinkExpiresAt,
	originalLinkLifetimeMs,
	originalRetryUntil,
	resultExpiresAt,
	saveExpiresAt,
} from "../jobs/result-window";
import type { createJobTracking, ResultDelivery, SaveRead } from "../jobs/tracking";
import { diskFull } from "../media-staging/disk-space";
import { contractC2Colour } from "../queue/c2-contract";
import { contractFrameAllowance, contractReader, contractSetSave } from "../queue/contract";
import { qualifiedLayers } from "../queue/contracts/layer-delivery";
import {
	hasOriginalClaim,
	isProductionOriginal,
	permittedLayerSave,
} from "../queue/contracts/original-claim";
import { capture } from "../queue/contracts/original-delivery";
import { hasLayerBinding, hasSetBinding } from "../queue/contracts/original-set-binding";
import { requiresSaveInputProof, videoInputGuard } from "../queue/contracts/poyo-input";
import { extensionDistinctOutput, isExtensionClaim } from "../queue/contracts/seedance-extension";
import {
	pausedSharedVersion,
	sharedClosed,
	sharedVersion,
} from "../queue/contracts/shared-video-binding";
import { validSharedClaim } from "../queue/contracts/shared-video-claim";
import { contractPositionedSave } from "../queue/positioned-contract";
import {
	isOriginalVideoId,
	isProductionH3,
	isSharedOriginal,
	reviewSigner,
} from "../queue/review-signature";
import { downloadVideo } from "../video-media/download";
import { UnsupportedVideoError } from "../video-media/errors";
import type { C2Colour } from "../video-media/hevc-vui";
import {
	happyWanPreviewTrial,
	saveProfile,
	seedanceProPreviewTrial,
	videoByteLimit,
} from "../video-media/limits";
import { verifyVideoFile } from "../video-media/verify-video";
import { type CaptureBudget, CaptureCleanupFailed, captureDiskFull } from "./capture";
import { captureRecovery } from "./capture-recovery";
import {
	DeliveryStopped,
	DeliveryUnavailable,
	direct,
	downloadImage,
	type Transport,
} from "./download";
import { stopKey } from "./original-storage";
import { pairVerification } from "./pair-verification";
import { classifyLayer, PositionedLinksExpired } from "./positioned-capture";
import { savePositioned } from "./positioned-save";
import { setCaptureSlots, setCaptures } from "./set-capture";
import { createSetSave, observed, retentionLimit } from "./set-save";
import { StaleResultLink, singleCaptures } from "./single-capture";
import { createSlots } from "./slots";
import { galleryStorage, type Publication, unremovedScratch } from "./storage";
import { UnsupportedGalleryImage, verifyImage } from "./verify-image";

type AutoSaveDependencies = {
	/** Paired retrieval is fixture-only. Never inherit the production transport. */
	offlinePair?: {
		tracker: NonNullable<ReturnType<typeof createJobTracking>["pairWorker"]>;
		transport: Transport;
	};
	/** One status read for this job under its cooldown, gate and key; never a submission. */
	readForSave: (id: string, attempt: string) => Promise<SaveRead>;
	/** Whether each job's original key is still current and readable. */
	readability: () => Promise<(job: ImageJob) => boolean>;
	now?: () => number;
	transport?: Transport;
	/** Explicit candidate limits for offline qualification. */
	captureLimits?: CaptureBudget;
	transferImage?: typeof downloadImage;
	transferVideo?: typeof downloadVideo;
	frameAllowanceFor?: typeof contractFrameAllowance;
	/** Resolves the colour from an authenticated historical C2 claim. */
	c2ColourFor?: (job: ImageJob) => C2Colour | undefined;
	verify?: typeof verifyImage;
	verification?: ReturnType<typeof createSlots>;
	/** Delays before the second and third try of a failed download. */
	backoff?: readonly [number, number];
	/** Delay before looking again after a database write that records an outcome failed. */
	settleRetryDelay?: number;
	/** Bytes sets waiting between tries may retain together. */
	retentionBytes?: number;
	/** Shared allowance for image and capture staging, including unfinished cleanup. */
	stagingBytes?: number;
	/** Records diagnostic events. */
	record?: RecordEvent;
};

// At most two image and one video transfer at a time; the rest wait. The two image transfers
// verify one at a time.
const caps = { image: 2, video: 1 };
// The longest delay setTimeout accepts; a longer one fires at once.
const timerLimit = 2_147_483_647;
const nothing = () => false;

/** The result, or a redirect from it, is a clip or sound this job submitted. */
class ReturnedInput extends UnsupportedGalleryImage {}

/** A complete file outside the Gallery profile; another download cannot change it. */
function refusal(error: unknown): SaveHold | null {
	if (error instanceof UnsupportedGalleryImage) return "unsupported";
	if (error instanceof UnsupportedVideoError)
		return error.reason === "webm" ? "webm" : "unsupported";
	return null;
}

type LocalPair =
	PairFile | { job_id: string; position: 1 | 2; revision: string; retiring: BoundRetirement };

/** A database write that records an attempt's outcome failed; it never counts as a try. */
class SettleFailure extends Error {}
const settling = <T>(write: Promise<T>) =>
	write.catch((cause: unknown) => {
		throw new SettleFailure("The save outcome was not recorded.", { cause });
	});

/**
 * Carries out every durable save intent (D9): claims it, downloads from the delivery the
 * completing read observed (or one recovery read), verifies and publishes under the fence.
 * Signed links stay in this memory only.
 */
export function createAutoSave(
	installation: RuntimeInstallation,
	{
		offlinePair,
		readForSave,
		readability,
		now = Date.now,
		transport = direct,
		captureLimits: requestedLimits,
		transferImage = downloadImage,
		transferVideo = downloadVideo,
		frameAllowanceFor = contractFrameAllowance,
		c2ColourFor,
		verify = verifyImage,
		verification = createSlots(1),
		backoff = saveBackoff,
		settleRetryDelay = 30_000,
		retentionBytes = retentionLimit,
		stagingBytes = imageStagingLimit,
		record,
	}: AutoSaveDependencies,
) {
	const captureLimits = requestedLimits && Object.freeze({ ...requestedLimits });
	const pairs =
		typeof offlinePair?.transport?.request === "function" &&
		typeof offlinePair.transport.resolve === "function"
			? offlinePair.tracker
			: undefined;
	const saves = saveIntentStore(installation, pairs?.enabled);
	let pairRetryFloor = 0;
	const pairRetry: PairRetry | undefined = pairs && {
		now,
		readable: pairs.readable,
		available: pairs.available,
		bind(id, revision, slot, floor) {
			pairs.bind(id, revision, slot, floor);
			pairRetryFloor = Math.max(pairRetryFloor, floor);
		},
	};
	const localPairs =
		pairs &&
		pairVerification(installation, pairs.enabled, now, verification, pairs.readable, pairRetry);
	const recovering = new Map<string, Promise<void>>();
	const extensionDisabled = (job: ImageJob) =>
		!extensionEnabled(installation) && isExtensionClaim(job);
	const readC2 =
		c2ColourFor ??
		(async (job: ImageJob) => contractC2Colour(await reviewSigner(installation), job));
	const staging = galleryStagingStore(installation);
	const stagingLimit = Math.min(stagingBytes, imageStagingLimit);
	const jobs = imageJobStore(installation);
	const storage = galleryStorage(installation, record);
	const deliveries = new Map<string, ResultDelivery>();
	const active = new Map<
		string,
		{
			video: boolean;
			token: string;
			done: Promise<void>;
			missing: boolean;
			transfer: boolean;
			superseded?: boolean;
		}
	>();
	const shutdown = new AbortController();
	const singles = (limits: CaptureBudget) =>
		singleCaptures(installation, limits, {
			signal: shutdown.signal,
			transport,
			storage,
			videoStopped,
			videoProfile,
			verification,
			verify,
			now,
			backoff,
		});
	const production = singles(capture);
	const trial = captureLimits && singles(captureLimits);
	const capturesFor = (id: string) => (isProductionOriginal(id) ? production : trial);
	const entry = runtimeEntry(installation);
	const recovery = captureRecovery(now, settleRetryDelay);
	const capturedSets =
		trial &&
		setCaptures(installation, trial, storage, shutdown.signal, now, backoff, recovery.keep);
	let classifying: Promise<void> | undefined;
	const verifyAfter = new Map<string, number>();
	const captureStops = new Map<string, AbortController>();

	async function imageStopped(id: string, token: string) {
		const latest = await jobs.get(id);
		return !latest || latest.save_attempt !== token || sharedClosed(latest);
	}

	const sets = createSetSave({
		stopped: imageStopped,
		storage,
		verification,
		transport,
		transferImage,
		verify,
		signal: shutdown.signal,
		limit: retentionBytes,
	});
	const cleanupDue = new Map<string, number>();
	type PositionedAttempt = ReturnType<typeof storage.positionedAttempt>;
	const positionedAttempts = new Map<string, PositionedAttempt>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	// A later look after a failed database operation, even if nothing else wakes the worker.
	let recheck: ReturnType<typeof setTimeout> | undefined;
	let started = false;
	// The running fill pass, if any; shutdown waits for it.
	let pass: Promise<void> | undefined;
	let again = false;
	// The last pass left a due job waiting for a transfer slot.
	let capped = false;

	const expired = (job: ImageJob, at = now()) => {
		const end =
			job.operation === layerOperation && !hasOriginalClaim(job)
				? linksExpireAt(job)
				: saveExpiresAt(job);
		return end !== null && end <= at;
	};

	// Refresh can reject the result or shorten its window. A new deadline cannot renew an old link.
	async function videoStopped(id: string, token: string, linkExpiry?: number) {
		const latest = await jobs.get(id);
		const at = now();
		return (
			!latest ||
			extensionDisabled(latest) ||
			sharedClosed(latest) ||
			latest.save_attempt !== token ||
			latest.save_hold !== null ||
			expired(latest, at) ||
			(linkExpiry !== undefined && linkExpiry <= at)
		);
	}

	const running = (video: boolean) =>
		[...active.values()].filter((attempt) => attempt.transfer && attempt.video === video).length;

	// A capacity wait owns no Save claim or transfer slot. A release wakes a fresh
	// eligibility scan, even if the previous pass is still finishing.
	function reserveLegacyWriter(writer: "video" | { token: string; bytes: number }) {
		const exporting = entry.exportWriters;
		if (!exporting) return true;
		try {
			if (writer === "video") exporting.checkVideo();
			else exporting.reserveImage(writer.token, writer.bytes);
			return true;
		} catch (error) {
			if (!diskFull(error)) throw error;
			entry.onDiskRelease = () => {
				entry.onDiskRelease = undefined;
				wake();
				entry.saveRecheck = pass;
			};
			return false;
		}
	}

	function releaseWriter(token: string) {
		entry.captureWriters.delete(token);
		entry.exportWriters?.releaseImage(token);
	}

	function retryFill() {
		if (shutdown.signal.aborted) return;
		clearTimeout(recheck);
		recheck = setTimeout(wake, settleRetryDelay).unref();
	}

	/**
	 * The Save contract of a set job. A set operation whose stored contract no other version
	 * may read is refused as unsupported before any transfer.
	 */
	function setContract(job: ImageJob): SetSave | null {
		if (isVideoJob(job)) return null;
		const save = contractSetSave(job.contract);
		if (!save && !isKlingSet(job)) return null;
		if (!save || contractReader(job.contract, "image", job.provider, job) !== "current")
			throw new UnsupportedGalleryImage();
		return save;
	}

	async function videoProfile(job: ImageJob) {
		if (isExtensionClaim(job)) return saveProfile(30);
		if (isProductionH3(job.id)) return saveProfile(15);
		// Single capture authenticates the job again at retrieval and classification.
		if (isSharedOriginal(job.id)) {
			if (!(await installation.use((db) => currentOriginal(db, job))))
				throw new UnsupportedGalleryImage();
			return sharedVersion(job.binding) === 6 ? seedanceProPreviewTrial : happyWanPreviewTrial;
		}
		// A malformed stored limit fails before any transfer, not after a download.
		const c2Colour =
			job.provider === "poyo" && job.model === "seedance-2.5" && job.operation === "text-to-video"
				? await readC2(job)
				: undefined;
		return saveProfile(job.save_seconds, frameAllowanceFor(job), c2Colour);
	}

	const extensionAllowed = (job: ImageJob) =>
		installation.use((db) =>
			db.transaction((tx) => permitsExtension(tx, job, "save", extensionEnabled(installation))),
		);

	// Why a redirect was refused, while its exclusion could not be stored. Jobs then closes every
	// link of the job, and the next try can still explain itself.
	const unstored = new Map<string, Error>();

	async function requireGuardedOutput(job: ImageJob) {
		const guard = await storage.guardedOutput(job);
		if (!guard) throw new UnsupportedGalleryImage();
		return guard;
	}

	async function publish(job: ImageJob, token: string, delivery: ResultDelivery) {
		const { signal } = shutdown;
		// A one-image job is never saved from a set delivery.
		if (!("url" in delivery) || "jobId" in delivery) throw new UnsupportedGalleryImage();
		if (!isVideoJob(job)) {
			// Poyo.ai kling-4.0-image's 8K profile, or the standard one (G13b).
			const profile = galleryProfile(job.provider, job.model, job.operation);
			const bytes = await transferImage(delivery.url, transport, signal, profile, undefined, () =>
				imageStopped(job.id, token),
			);
			const info = await verification.run(signal, () => {
				// Reclaim finished reads and transfer chunks before the 8K decode allocates
				// its raster, including buffers released while waiting for this slot.
				if (profile === largeProfile) Bun.gc(true);
				return verify(bytes, profile);
			});
			// Shutdown releases a save it stopped during verification, as it does a transfer.
			signal.throwIfAborted();
			return storage.publish(job.id, token, bytes, info);
		}
		const profile = await videoProfile(job);
		const path = storage.scratchPath(token);
		try {
			const extension = isExtensionClaim(job);
			// A cached link can outlive the Review signer. Rebuild the input check
			// using the current key rather than trusting a cached predicate.
			const guard =
				!extension && delivery.guardedInput ? await requireGuardedOutput(job) : undefined;
			const output = extension
				? extensionDistinctOutput(job, await installation.use(availableReviewSignerIn), "transfer")
				: guard?.output;
			const mixed = isExtMixedJob(job);
			const exclusions = mixed ? await redirectExclusions(installation, job) : undefined;
			if (mixed && !exclusions) throw unstored.get(job.id) ?? new UnsupportedGalleryImage();
			let returned = false;
			// Every candidate and hop also answers to the redirectors Jobs already excludes.
			const admits =
				output && exclusions
					? (url: string) => {
							const excluded = exclusions.excludes(url);
							returned = !!guard?.submittedFile?.(url) || (excluded && exclusions.returnedInput);
							return !excluded && output(url);
						}
					: output;
			const refused = () => (returned ? new ReturnedInput() : new UnsupportedGalleryImage());
			if ((extension || delivery.guardedInput) && !admits?.(delivery.url)) throw refused();
			let ended: Error | undefined;
			const source = admits
				? {
						url: delivery.url,
						fallback: delivery.fallback && admits(delivery.fallback) ? delivery.fallback : null,
						distinctOutput: admits,
						async onInputRedirect(chain: readonly string[], role: "primary" | "alternate") {
							const refusal = refused();
							if (mixed) unstored.set(job.id, refusal);
							await blockWanRedirects(installation, job, chain, role, returned);
							unstored.delete(job.id);
							// Once stored, a primary that leads to an input ends Save. A backup leaves the
							// primary to be tried again.
							if (mixed && role === "primary") ended = refusal;
						},
					}
				: delivery;
			const guarded = extension || !!output;
			const stopped = async () => {
				if (extension && !(await extensionAllowed(job))) return true;
				if (await videoStopped(job.id, token, delivery.expiresAt)) return true;
				if (delivery.guardedInput) await requireGuardedOutput(job);
				return false;
			};
			const bytes = await transferVideo(source, path, transport, signal, stopped, guarded).catch(
				(error) => {
					throw ended ?? error;
				},
			);
			// The limit the job was reviewed and claimed with (D6); null keeps the legacy rule.
			const info = await verifyVideoFile(path, profile, undefined, () => signal.throwIfAborted());
			signal.throwIfAborted();
			return await storage.publishVideo(guarded ? job : job.id, path, token, {
				...bytes,
				...info,
			});
		} finally {
			// Publication renames the scratch away; any other outcome discards only this attempt's file.
			await rm(path, { force: true }).catch(() => unremovedScratch(basename(path), record));
		}
	}

	/**
	 * Resolves false when the intent was no longer claimable, so nothing changed. `expiring` claims
	 * a set whose links expired before its due time, to publish what it kept.
	 */
	async function attempt(scanned: ImageJob, token: string, expiring = false, admitted?: ImageJob) {
		const { id } = scanned;
		const job =
			admitted ??
			(expiring
				? await saves.claimExpired(id, token, now())
				: await saves.claim(scanned, token, now()));
		if (!job) return false;
		if (extensionDisabled(job)) {
			await saves.release(id, token);
			return false;
		}
		const marked = hasOriginalClaim(job);
		const extension = isExtensionClaim(job);
		const captures = extension ? undefined : capturesFor(id);
		const guardedInput = videoInputGuard(job, undefined);
		const target = marked || extension || guardedInput ? job : id;
		const taken = deliveries.get(id);
		// A completion may wait for a staging slot or a retry after the task changed.
		const belongs = (delivery: ResultDelivery) =>
			isProductionOriginal(id) ||
			!("layers" in delivery) ||
			(delivery.owner ? isDeepStrictEqual(delivery.owner, deliveryIdentity(job)) : !marked);
		let delivery = taken && belongs(taken) ? taken : undefined;
		// The link a try deferred under this claim keeps for the next one.
		let keep: ResultDelivery | undefined;
		let contract: SetSave | null = null;
		let positionedSave: PositionedAttempt | undefined;
		let signal = shutdown.signal;
		const interrupted = () =>
			!signal.aborted &&
			delivery &&
			matchesTask(job, delivery) &&
			saves.interrupted(job, token).catch(nothing);
		try {
			shutdown.signal.throwIfAborted();
			// Select the guarded delivery shape only after authenticating its claim.
			contract = marked ? null : setContract(job);
			const layer = job.operation === layerOperation || hasLayerBinding(job);
			const positioned = layer ? await permittedLayerSave(job, captures?.permits) : null;
			// Remove can finish while Download again is still waiting for its status read.
			if (positioned) {
				positionedSave = storage.positionedAttempt(
					id,
					token,
					positioned.count,
					marked ? job : undefined,
				);
				positionedAttempts.set(id, positionedSave);
			}
			const stop = captures && !positioned ? new AbortController() : undefined;
			if (stop) captureStops.set(id, stop);
			const local = positionedSave?.signal ?? stop?.signal;
			if (local) signal = AbortSignal.any([signal, local]);
			if (expired(job)) {
				// Expiry can cross the staging claim. Finish prior captures without spending a try.
				if (contract && (await capturedSets?.stop(job, token))) return true;
				const finished = contract && (await sets.expire(id, token));
				if (finished?.kind === "published")
					await settlePublication(id, token, finished.publication);
				else await settling(saves.expire(target, token, now()));
				return true;
			}
			// Expiry can settle without a key. An unsupported hold requires a current credential.
			if (extension && !(await extensionAllowed(job))) throw new UnsupportedGalleryImage();
			if (layer && !positioned) throw new UnsupportedGalleryImage();
			if (marked && !positioned) {
				if (!(await captures?.permits(job))) throw new UnsupportedGalleryImage();
				signal.throwIfAborted();
				if (hasSetBinding(job)) contract = setContract(job);
			}
			if (!delivery) {
				if (guardedInput) await requireGuardedOutput(job);
				if (isProductionOriginal(id) && now() >= originalRetryUntil(job))
					throw new StaleResultLink();
				const read = await readForSave(id, token);
				signal.throwIfAborted();
				if ((hasSetBinding(job) || hasLayerBinding(job)) && expired(job)) {
					await settling(saves.expire(target, token, now()));
					return true;
				}
				if (
					contract &&
					capturedSets &&
					read.kind !== "cooldown" &&
					!(read.kind === "paused" && read.note === "status-size") &&
					(read.kind !== "delivered" || !("set" in read.delivery)) &&
					(await capturedSets.stop(job, token))
				)
					return true;
				if (read.kind === "expired" && contract) {
					const finished = await sets.expire(id, token);
					if (finished?.kind === "published") {
						await settlePublication(id, token, finished.publication);
						return true;
					}
				}
				// A read that ran without a usable link ends in Download failed: D9 allows no further read.
				if (read.kind === "cooldown")
					await settling(saves.defer(target, token, read.until, job.save_tries));
				else if (read.kind === "paused") await settling(saves.release(id, token));
				else if (read.kind === "expired") await settling(saves.expire(target, token, now()));
				else if (read.kind === "failed") {
					const reason = await failureReason(target);
					await settling(saves.hold(target, token, "failed", now(), undefined, reason));
				}
				if (read.kind !== "delivered") return true;
				if (!belongs(read.delivery)) {
					// A shared read for another task cannot settle this one. An unbound
					// result from our own recovery read supplies no usable link (D9).
					if ("layers" in read.delivery && read.delivery.owner)
						await settling(saves.release(id, token));
					else await settling(saves.hold(target, token, "failed", now()));
					return true;
				}
				delivery = read.delivery;
			}
			// A Refresh handoff or a retained retry may predate this claim.
			if (!matchesTask(job, delivery)) throw new UnsupportedGalleryImage();
			if (contract) {
				if (!("set" in delivery)) throw new UnsupportedGalleryImage();
				const tries = job.save_tries + 1;
				// Recheck before each member, including a status read that crossed the deadline.
				const latest = saveExpiresAt((await jobs.get(id)) ?? job);
				if (capturedSets) {
					if (
						await capturedSets.transfer(
							job,
							token,
							contract,
							delivery,
							signal,
							() => latest !== null && latest <= now(),
						)
					)
						keep = delivery;
					else await settling(saves.release(id, token));
					return true;
				}
				const result = await sets.run(
					id,
					token,
					contract,
					delivery,
					tries >= saveTryLimit,
					() => latest !== null && latest <= now(),
				);
				if (result.kind === "published") await settlePublication(id, token, result.publication);
				else if (result.kind === "expired") await settling(saves.expire(target, token, now()));
				else if (result.kind === "failed")
					await settling(saves.hold(id, token, "failed", now(), tries, result.outcome));
				else if ((await saves.defer(id, token, now() + backoff[tries - 1], tries)) === "done")
					keep = delivery;
				else await sets.discard(id);
				return true;
			}
			if (positioned && positionedSave) {
				if (!("layers" in delivery)) throw new UnsupportedGalleryImage();
				const { layers } = delivery;
				await settlePublication(
					id,
					token,
					await savePositioned(positionedSave, positioned, layers, {
						stopped: () => imageStopped(id, token),
						capture: captureLimits && {
							reviewed: marked ? job : undefined,
							installation,
							limits: captureLimits,
							id,
							token,
							transferred() {
								const work = active.get(id);
								if (work?.token === token) work.transfer = false;
								wake();
							},
						},
						signal,
						transferImage,
						transport,
						verification,
						expired: (deadline) => (deadline != null && deadline <= now()) || expired(job),
					}),
				);
			} else if (captures && !guardedInput) {
				if (!("url" in delivery)) throw new UnsupportedGalleryImage();
				const publication = await captures.transfer(job, token, delivery, signal);
				if (publication === "saved") keep = delivery;
				else await settlePublication(id, token, publication);
			} else await settlePublication(id, token, await publish(job, token, delivery));
		} catch (error) {
			if (recovery.has(id)) return true;
			const disk = !!captures && captureDiskFull(error);
			const cleanup = error instanceof CaptureCleanupFailed ? error.retry : undefined;
			const linkExpiry = delivery && "expiresAt" in delivery ? delivery.expiresAt : undefined;
			const videoHalted =
				error instanceof DeliveryStopped ||
				(!signal.aborted &&
					error instanceof DeliveryUnavailable &&
					isVideoJob(job) &&
					(await videoStopped(id, token, linkExpiry)));
			// Shutdown and Remove can also happen during the expiry read. Neither spends a try.
			const stopped = signal.aborted;
			// Keep a real disk shortage through shutdown even if cleanup finds it.
			if (disk || cleanup) {
				// Cleanup and recording a shortage can fail independently. Retain the
				// original fence until settlement, without occupying a transfer slot.
				const failedAt = now();
				recovery.keep(id, {
					cleanup,
					claim: {
						token,
						disk,
						async settle(shortage) {
							if (stopped && !shortage) {
								await saves.release(id, token);
								return;
							}
							if (shortage && !(contract && (await capturedSets?.stop(job, token, "disk"))))
								await saves.hold(
									target,
									token,
									"failed",
									now(),
									job.save_tries,
									'{"reason":"disk"}',
								);
							const deferred =
								!shortage &&
								(await deferFailure(target, token, job.save_tries, failedAt, delivery));
							if (deferred) return;
							// Retry may have received its own handoff while cleanup waited.
							if (isOriginalVideoId(id)) {
								if (await interrupted()) return;
								if (deliveries.get(id) !== delivery) return;
							}
							deliveries.delete(id);
						},
					},
				});
				if (!stopped && !disk && job.save_tries + 1 < saveTryLimit) keep = delivery;
			} else if (stopped) await saves.release(id, token).catch(() => {});
			else if (error instanceof SettleFailure) throw error;
			else if (
				error instanceof StaleResultLink ||
				(videoHalted && linkExpiry !== undefined && linkExpiry <= now())
			) {
				// A recovery link can expire before the job. A fresh video handoff
				// can continue Save, but expiry alone cannot trigger another read.
				const latest = await jobs.get(id);
				const renewed = videoHalted && deliveries.has(id) && deliveries.get(id) !== taken;
				if (renewed || (latest && expired(latest)))
					await settling(saves.expire(target, token, now()));
				else await settling(saves.hold(target, token, "failed", now()));
			}
			// expire only clears a due time for confirmed expiry. Otherwise it releases this claim.
			else if (error instanceof PositionedLinksExpired || videoHalted)
				await settling(saves.expire(target, token, now()));
			else {
				const hold = refusal(error);
				const tries = job.save_tries + 1;
				if (hold)
					await saves.hold(
						target,
						token,
						hold,
						now(),
						contract && !marked ? tries : undefined,
						error instanceof ReturnedInput ? returnedInputOutcome : undefined,
					);
				else if (await deferFailure(target, token, job.save_tries, now(), delivery))
					keep = delivery;
			}
		} finally {
			const resumed = isOriginalVideoId(id) && (await interrupted());
			if (resumed) keep = delivery;
			captureStops.delete(id);
			positionedAttempts.delete(id);
			// A resumed video attempt keeps its first URL even when Retry supplied
			// a recovery link. Never pass it to a new Download again intent.
			if (deliveries.get(id) === taken) deliveries.delete(id);
			if (signal.aborted || active.get(id)?.superseded) keep = undefined;
			if (keep && (resumed || !deliveries.has(id))) deliveries.set(id, keep);
			// Only a set waiting for its next try keeps verified members.
			if (!keep) await sets.discard(id);
		}
		return true;
	}

	async function settlePublication(id: string, token: string, publication: Publication) {
		if (publication === "saved") deliveries.delete(id);
		// A replaced key leaves the claim in place; give it back. Remove already cleared it.
		else await settling(saves.release(id, token));
	}

	function matchesTask(job: ImageJob, delivery: ResultDelivery) {
		const guardedInput = videoInputGuard(job, undefined);
		if (guardedInput || "guardedInput" in delivery)
			return (
				!!guardedInput &&
				isVideoJob(job) &&
				"guardedInput" in delivery &&
				isDeepStrictEqual(delivery.guardedInput, deliveryIdentity(job))
			);
		if (isExtensionClaim(job) || "extension" in delivery)
			return (
				isExtensionClaim(job) &&
				"extension" in delivery &&
				isDeepStrictEqual(delivery.extension, deliveryIdentity(job))
			);
		if (isProductionOriginal(job.id))
			return (
				"jobId" in delivery &&
				delivery.jobId === job.id &&
				delivery.taskId === job.task_id &&
				typeof delivery.url === "string" &&
				delivery.url.length > 0 &&
				delivery.fallback === null &&
				!("set" in delivery) &&
				!("layers" in delivery) &&
				Number.isSafeInteger(delivery.observedAt) &&
				delivery.observedAt >= (job.submission_recorded_at ?? job.created_at) &&
				delivery.observedAt <= now()
			);
		if ("jobId" in delivery) return false;
		if ("layers" in delivery) return true; // The layer owner was checked before use.
		return hasOriginalClaim(job)
			? "taskId" in delivery && delivery.taskId === job.task_id
			: !("taskId" in delivery);
	}

	async function permitsSet(job: ImageJob) {
		return (
			!extensionDisabled(job) &&
			!sharedClosed(job) &&
			(!hasOriginalClaim(job) || (hasSetBinding(job) && (await trial?.permits(job))))
		);
	}
	/** Retry missing positions: one status read, then only the unavailable positions. */
	async function attemptMissing(job: ImageJob, token: string, asked: string) {
		const { id } = job;
		// The links may expire while the request waits for a slot or during its status read.
		const expiry = (end: number | null) => () => end !== null && end <= now();
		let cooldown: number | undefined;
		try {
			if (shutdown.signal.aborted || !(await permitsSet(job))) return true;
			const contract = contractSetSave(job.contract);
			const revision = await storage.setHeader(id);
			// Remove and Download again retire the revision the owner asked about.
			if (!contract || !revision || revision.setAttempt !== asked || setContract(job) === null)
				return true;
			if (expiry(linksExpireAt(job))()) return true;
			const read = await readForSave(id, token);
			if (shutdown.signal.aborted) return true;
			// A cooldown or the provider gate: run again when it ends, without counting a try.
			if (read.kind === "cooldown") cooldown = read.until;
			if (read.kind !== "delivered" || !("set" in read.delivery)) return true;
			// A ToAPIs read may record a new expiry.
			const latest = await jobs.get(id);
			if (!latest || !(await permitsSet(latest))) return true;
			if (!matchesTask(job, read.delivery)) return true;
			const expired = expiry(linksExpireAt(latest));
			if (capturedSets) {
				const stop = new AbortController();
				captureStops.set(id, stop);
				try {
					await capturedSets.transfer(
						job,
						token,
						contract,
						read.delivery,
						AbortSignal.any([shutdown.signal, stop.signal]),
						expired,
						asked,
					);
				} finally {
					captureStops.delete(id);
				}
			} else await sets.missing(id, token, contract, revision, read.delivery, expired);
		} finally {
			// Success already cleared the claim; every other outcome gives it back without a try.
			if (cooldown !== undefined) await saves.deferMissing(id, token, asked, cooldown, now());
			else if (!recovery.has(id)) await saves.release(id, token);
		}
		return true;
	}

	/**
	 * `retryMissing` holds the revision a Retry missing positions request was asked for;
	 * `expiring` finalizes a set whose links expired before its due time.
	 */
	function begin(
		job: ImageJob,
		expiring = false,
		admission?: { token: string; revision?: string },
	) {
		const video = isVideoJob(job);
		const token = admission?.token ?? crypto.randomUUID();
		const revision = admission?.revision;
		const done = (
			revision !== undefined
				? attemptMissing(job, token, revision)
				: attempt(job, token, expiring, admission && job)
		)
			// A failed database write gives the claim back so the intent is claimable or retryable
			// again; if this write fails too, the next pass clears it, or startup counts it as a try.
			// It looks again only after a delay, so a failing database is not retried in a loop and a
			// quiet one is not left waiting.
			.catch(() => {
				// A rejected transfer may already have handed its claim to cleanup.
				if (recovery.has(job.id)) return true;
				return saves.release(job.id, token).then(nothing, nothing).finally(retryFill);
			})
			.then((changed) => {
				active.delete(job.id);
				// A finished attempt, or a missed claim that frees a slot a due job waits for, looks
				// again. A missed claim is not claimable again, so this cannot spin.
				if (changed || capped) wake();
			});
		active.set(job.id, {
			video,
			token,
			done,
			missing: revision !== undefined,
			transfer: !expiring,
		});
	}

	/** A full charge becomes reusable only after the remaining files have been accounted for. */
	async function reconcile(charge: StagingCharge, time: number, waiting: number[]) {
		const { job_id: id } = charge;
		if (!charge.bytes || active.has(id)) return false;
		const retained = sets.retainedMembers(id);
		const bytes = retained.reduce((sum, member) => sum + member.size, 0);
		if (charge.attempt === null && charge.bytes === bytes) return false;
		const due = cleanupDue.get(id);
		if (due !== undefined && due > time) {
			waiting.push(due);
			return true;
		}
		try {
			await capturesFor(id)?.originals.retryRetired(id);
			if (
				await storage.reconcileImageStaging(
					charge,
					retained.map(({ staged }) => basename(staged)),
					bytes,
				)
			) {
				if (charge.attempt) releaseWriter(charge.attempt);
				cleanupDue.delete(id);
				return false;
			}
		} catch {
			// A temporary filesystem or database refusal leaves the current full charge in place.
		}
		const next = now() + settleRetryDelay;
		cleanupDue.set(id, next);
		waiting.push(next);
		return true;
	}

	// One local classifier can wait for the shared decoder. Pending revisions
	// live on disk and never occupy the two image or one video transfer slots.
	async function verifyNext(
		waiting: number[],
		pendingPairs: LocalPair[],
		pendingSets: ImageJob[],
		pendingRows: Awaited<ReturnType<(typeof production)["pending"]>>,
	) {
		if (classifying) return;
		const ready = (id: string) => {
			if (active.has(id)) return false;
			const due = verifyAfter.get(id);
			if (due !== undefined && due > now()) {
				waiting.push(due);
				return false;
			}
			verifyAfter.delete(id);
			return true;
		};
		function start(job: ImageJob, work: Promise<boolean>) {
			const pending = deliveries.get(job.id);
			classifying = work.then(
				(retry) => {
					if (!retry && deliveries.get(job.id) === pending) deliveries.delete(job.id);
					classifying = undefined;
					wake();
				},
				() => {
					classifying = undefined;
					// A transient local failure must not block other captured jobs.
					verifyAfter.set(job.id, now() + settleRetryDelay);
					wake();
				},
			);
		}
		if (localPairs && pairs && pairRetry)
			for (const row of pendingPairs) {
				const key = pairKey(row.job_id, row.position);
				const revision = pairReview(row);
				if (active.has(key) || recovering.has(row.job_id)) continue;
				verifyAfter.delete(revision);
				const stop = new AbortController();
				captureStops.set(key, stop);
				const signal = AbortSignal.any([shutdown.signal, stop.signal]);
				const task =
					"retiring" in row
						? production.originals.retirePair(row.retiring, pairs.enabled, pairRetry, signal)
						: localPairs.finish(row, signal);
				classifying = task
					.catch(() => {
						if (!signal.aborted) verifyAfter.set(revision, now() + settleRetryDelay);
					})
					.finally(() => {
						captureStops.delete(key);
						classifying = undefined;
						wake();
					});
				return;
			}
		if (capturedSets)
			for (const job of pendingSets) {
				if (extensionDisabled(job) || !ready(job.id)) continue;
				const permitted = await permitsSet(job);
				const contract = permitted ? setContract(job) : null;
				if (permitted && !contract) continue;
				start(job, capturedSets.finish(job, contract, pendingRows));
				return;
			}
		for (const row of pendingRows) {
			const captures = capturesFor(row.job_id);
			if (!captures || !ready(row.job_id)) continue;
			const job = await jobs.get(row.job_id);
			if (
				job?.state !== "completed" ||
				extensionDisabled(job) ||
				sharedClosed(job) ||
				job.save_attempt ||
				job.save_hold === "removed" ||
				(hasSetBinding(job) && !isProductionOriginal(job.id))
			)
				continue;
			if (
				!isProductionOriginal(job.id) &&
				(job.operation === layerOperation || hasLayerBinding(job))
			) {
				const positioned = await permittedLayerSave(job, captures.permits);
				const reviewed = hasOriginalClaim(job) ? job : undefined;
				if (!positioned && !reviewed) continue;
				start(
					job,
					classifyLayer(installation, positioned, row, {
						signal: shutdown.signal,
						verification,
						reviewed,
					}).then(() => true),
				);
				return;
			}
			if (!hasOriginalClaim(job) && (isKlingSet(job) || contractSetSave(job.contract))) continue;
			if (row.position !== 1 || job.save_due !== null || job.save_hold) continue;
			start(job, captures.finish(job, row));
			break;
		}
	}

	/** Why nothing was left to save, when a backup link led to a submitted clip or sound. */
	async function failureReason(target: string | ImageJob, delivery?: ResultDelivery) {
		if (typeof target === "string" || !isExtMixedJob(target)) return;
		const known = !!delivery && "returnedBackup" in delivery && !!delivery.returnedBackup;
		return known || (await redirectExclusions(installation, target))?.returnedInput
			? returnedInputOutcome
			: undefined;
	}

	async function deferFailure(
		target: string | ImageJob,
		token: string,
		tries: number,
		failedAt: number,
		delivery?: ResultDelivery,
	) {
		if (tries + 1 >= saveTryLimit) {
			const reason = await failureReason(target, delivery);
			await saves.hold(target, token, "failed", failedAt, saveTryLimit, reason);
			return false;
		}
		const cutoff =
			typeof target !== "string" &&
			delivery &&
			"jobId" in delivery &&
			isProductionOriginal(target.id)
				? originalLinkExpiresAt(target, delivery.observedAt)
				: undefined;
		return (
			(await saves.defer(target, token, failedAt + backoff[tries], tries + 1, cutoff)) === "done"
		);
	}

	// Keep one writer or classifier per position across generations. Only
	// the same intent and revision inherit a verification deferral.
	const pairKey = (id: string, position: 1 | 2) => `pair/${id}/${position}`;
	const localGeneration = (row: LocalPair) =>
		"retiring" in row ? row.retiring.retirement.generation : row.member.generation;
	const pairReview = (row: LocalPair) =>
		`${pairKey(row.job_id, row.position)}/${localGeneration(row)}/${row.revision}`;
	let firstPriorScan = true;
	const priorAfter = new Map<string, number>();
	const inspectAfterRead = new Set<string>();
	const removals =
		pairs && production.originals.jointRemoval(() => pairs.enabled() && !shutdown.signal.aborted);
	const removalRetries = new Map<string, { after: number; wake: boolean }>();
	async function finishRemovals(waiting: number[], time: number) {
		if (!pairs?.enabled() || !removals) return;
		for (const { id } of await removals.pending()) {
			if (shutdown.signal.aborted || !pairs.enabled()) return;
			if (entry.pairRemovals.has(id)) {
				waiting.push(time + settleRetryDelay);
				continue;
			}
			// The foreground action and startup each get the first attempt.
			if (entry.pairRemovalFailures.delete(id))
				removalRetries.set(id, { after: time + settleRetryDelay, wake: true });
			const retry = removalRetries.get(id);
			if (retry && retry.after > time) {
				if (retry.wake) waiting.push(retry.after);
				continue;
			}
			removalRetries.delete(id);
			entry.pairRemovals.add(id);
			try {
				// A disputed receipt can be rechecked on other work. Only an I/O failure
				// needs a timer of its own.
				const result = await removals.finish(id).catch(() => "failed" as const);
				if (result === "quarantined" || result === "failed") {
					const after = now() + settleRetryDelay;
					removalRetries.set(id, { after, wake: result === "failed" });
					if (result === "failed") waiting.push(after);
				}
			} finally {
				entry.pairRemovals.delete(id);
			}
		}
	}

	function beginPair(writer: PairWriter, stop: AbortController) {
		if (!offlinePair) return;
		const { token, job, position } = writer;
		const key = pairKey(job.id, position);
		const transfer = `${job.id}/${stopKey(writer)}`;
		captureStops.set(key, stop);
		async function cleaned() {
			if (entry.pairTransfers.get(transfer) !== stop) return;
			// A fenced settlement can still have stopped and synced its own partial.
			// Serialize this check with removal, including a claim not yet handed off.
			await installation.use(async (db) => {
				const intent = await pendingRemoval(db, job.id);
				if (
					!entry.closing.signal.aborted &&
					intent?.charges.some((c) => c.kind === "transfer" && stopKey(c) === stopKey(writer))
				) {
					const stopped = entry.pairStops.get(job.id) ?? new Set<string>();
					stopped.add(stopKey(writer));
					entry.pairStops.set(job.id, stopped);
				} else if ((await stagingWriters(db, "export", token)).length) {
					// A refused release is not proof of cleanup. Keep the exact retry
					// until the writer charge clears or a signed receipt takes it.
					throw Error("Pair writer charge is still outstanding");
				}
			});
			entry.pairTransfers.delete(transfer);
			releaseWriter(token);
			wake();
		}
		const signal = AbortSignal.any([shutdown.signal, stop.signal]);
		const done = (async () => {
			try {
				await offlinePair.tracker.capture(writer, offlinePair.transport, signal, cleaned);
			} catch (error) {
				if (error instanceof CaptureCleanupFailed) {
					recovery.keep(key, {
						cleanup: async () => {
							await error.retry();
							await cleaned();
						},
					});
				} else retryFill();
			} finally {
				captureStops.delete(key);
				if (writer.previousRevision && !signal.aborted) priorAfter.set(writer.previousRevision, 0);
				if (!recovery.has(key) && entry.pairTransfers.get(transfer) === stop) {
					entry.pairTransfers.delete(transfer);
					releaseWriter(token);
				}
				active.delete(key);
				wake();
			}
		})();
		active.set(key, { video: position === 1, token, done, missing: false, transfer: true });
	}

	// A replacement may have lost its damaged fallback while the writer ran.
	// Check pending ranks before using them. Also settle a last failed writer
	// and retry transient startup failures even if no rank remains.
	async function inspectPriors(waiting: number[], time: number) {
		const checked = new Map<string, () => Promise<boolean>>();
		if (!localPairs || !pairs?.enabled()) return checked;
		const previous = new Set(priorAfter.keys());
		const rows = await localPairs.priors(firstPriorScan || previous.size > 0);
		for (const row of rows) {
			if (!pairs.enabled() || shutdown.signal.aborted) return checked;
			const { revision } = row;
			previous.delete(revision);
			const due = priorAfter.get(revision);
			if (!firstPriorScan && row.member.due === null && due === undefined) continue;
			if (due !== undefined && due > time) {
				waiting.push(due);
				continue;
			}
			if (active.has(pairKey(row.job_id, row.position))) continue;
			if (recovering.has(row.job_id)) {
				// Even a held prior without a rank can be due during a sibling read.
				if (due !== undefined) inspectAfterRead.add(row.job_id);
				continue;
			}
			try {
				const { unchanged } = await localPairs.inspect(row, shutdown.signal);
				if (unchanged)
					checked.set(revision, () =>
						unchanged().catch(() => {
							// Refresh the queue without blocking unrelated saves on a busy prior.
							priorAfter.set(revision, now() + settleRetryDelay);
							return false;
						}),
					);
				priorAfter.delete(revision);
			} catch {
				if (!pairs.enabled() || shutdown.signal.aborted) return checked;
				const retry = now() + settleRetryDelay;
				priorAfter.set(revision, retry);
				waiting.push(retry);
			}
		}
		if (!pairs.enabled() || shutdown.signal.aborted) return checked;
		for (const revision of previous) priorAfter.delete(revision);
		firstPriorScan = false;
		return checked;
	}

	async function scanPairs(time: number, id?: string) {
		const queue = await saves.stagedPairs(time, now, id);
		// A clock rollback can invalidate the scan before it has armed a wake.
		if (!queue && pairs?.enabled()) retryFill();
		return queue;
	}

	async function fill() {
		// Keep claims that are settling a failed capture as well as running transfers.
		const tokens = [...active.values()].map((entry) => entry.token);
		tokens.push(...recovery.tokens());
		await saves.clearAbandoned(tokens);
		if (shutdown.signal.aborted) return;
		// Drop retained members when Remove, a new key or a hold stopped Save. Expiry can
		// still publish retained members even while staging cleanup is blocked.
		const retained = sets.ids();
		let readable = retained.length ? await readability() : undefined;
		for (const id of retained) {
			if (active.has(id)) continue;
			const job = await jobs.get(id);
			if (!job || job.save_hold || job.save_due === null || (!expired(job) && !readable?.(job)))
				await sets.discard(id);
		}
		const waiting: number[] = [];
		const cleaning = await recovery.retry(active, waiting);
		// Use the same eligibility time for local work, downloads and the next
		// wake. An expiry crossing these scans must still trigger publication.
		const time = now();
		await finishRemovals(waiting, time);
		// A clock rollback hides the new rank until its classification time.
		// Keep a wake even when this scan cannot see any runnable member.
		if (time < pairRetryFloor) waiting.push(Math.max(time + 1000, pairRetryFloor));
		// Keep this floor after a good scan too. The clock may roll back
		// before the due timer fires or during a later reservation.
		const pairClock = (id: string) => {
			const at = now();
			// A Refresh can also advance the source clock while a shortlisted
			// writer waits for the claim transaction.
			if (!Number.isSafeInteger(at) || at < Math.max(pairRetryFloor, pairs?.clockFloor(id) ?? 0))
				retryFill();
			else pairRetryFloor = at;
			return at;
		};
		// Read released work before its originals so a concurrent release cannot
		// cause us to finish a set with a snapshot missing its last positions.
		const pendingSets =
			capturedSets && !classifying
				? await capturedSets.pending(time, async (job) => {
						readable ??= await readability();
						return readable(job);
					})
				: [];
		const pendingRows = await production.pending();
		// After restart a candidate is already on disk. Export must not reserve it again.
		for (const row of pendingRows) if (row.candidate) entry.captureWriters.add(row.writing_attempt);
		const priors = await inspectPriors(waiting, time);
		const priorReady = (member: PairSlot) =>
			!member.previousRevision || priors.has(member.previousRevision);
		const prune = pairs?.cleanupSnapshot();
		const paired = pairs && (await scanPairs(time));
		if (paired?.length && Number.isSafeInteger(time))
			pairRetryFloor = Math.max(pairRetryFloor, time);
		// A classifier may have replaced a pending revision with a retirement.
		// Scan retirements second so neither the primary nor the startup entry
		// is dropped during that transition. Both tasks precede a recovery read.
		const pendingPairs: LocalPair[] = (await localPairs?.pending()) ?? [];
		if (pairs && paired) {
			const retained = new Map(pendingPairs.map((row) => [row.revision, localGeneration(row)]));
			for (const retiring of await production.originals.pendingPairRetirements(pairs.enabled)) {
				const { job, retirement, cutoff } = retiring;
				const { position, revision } = retirement;
				if (retirement.retryDue !== undefined || retirement.classifiedAt !== undefined) {
					const at = now();
					if (scheduledRetirement(job, retiring, at)) {
						retained.set(revision, retirement.generation);
						waiting.push(Math.min(cutoff ?? 0, resultExpiresAt(job) ?? 0));
					} else if (!recovering.has(job.id) && (await saves.expirePairStaged(job.id, at))) {
						// Cancellation changes the retirement identity. Reauthenticate
						// before local cleanup, even during a filesystem backoff.
						again = true;
						return;
					}
				}
				pendingPairs.push({ job_id: job.id, position, revision, retiring });
			}
			prune?.(paired, time, retained);
		}
		const reopened = new Set<string>();
		if (pairs && paired)
			for (const { job } of paired) if (await pairs.pendingRead(job.id)) reopened.add(job.id);
		pendingPairs.sort((a, b) => Number(reopened.has(b.job_id)) - Number(reopened.has(a.job_id)));
		// Use a single eligibility time for both classification and recovery.
		// A deferred local revision does not block the sibling's read.
		const readyPairs = pendingPairs.filter((row) => {
			const retry = verifyAfter.get(pairReview(row));
			if (retry === undefined || retry <= time) return true;
			waiting.push(retry);
			return false;
		});
		await verifyNext(waiting, readyPairs, pendingSets, pendingRows);
		for (const charge of await staging.reconcilable()) {
			if (shutdown.signal.aborted) return;
			if (!cleaning.has(charge.job_id) && (await reconcile(charge, now(), waiting)))
				cleaning.add(charge.job_id);
		}

		// A cached URL can expire during backoff or a capacity wait. A running
		// response or a committed file can still finish. Both wake another pass.
		for (const [id, link] of deliveries) {
			if (
				!isProductionOriginal(id) ||
				!("jobId" in link) ||
				link.jobId !== id ||
				typeof link.taskId !== "string" ||
				!Number.isSafeInteger(link.observedAt)
			)
				continue;
			const end = isSharedOriginal(id)
				? (link.expiresAt ?? 0)
				: link.observedAt + originalLinkLifetimeMs;
			if (end > time) waiting.push(end);
			else if (!active.has(id) && !recovery.has(id)) {
				// Refresh may already have stopped Save. Its cached link still expires.
				await saves.staleLink(id, link.taskId, time);
				if (deliveries.get(id) === link) deliveries.delete(id);
			}
		}
		const due = await saves.pendingSaves(time);
		const manual = await saves.missingRequests(time);
		if (shutdown.signal.aborted) return;
		const canRead =
			readable ?? (due.length || manual.length || paired?.length ? await readability() : nothing);
		if (shutdown.signal.aborted) return;
		capped = false;
		const staged = new Map<string, { job: ImageJob; revision?: string }>();
		let nextEligibility = (await saves.nextDue(time)) ?? Infinity;
		if (shutdown.signal.aborted) return;
		// pendingSaves is ordered by due, creation and ID. Merge its ordinary
		// video head with the first eligible staged video, retaining staging FIFO.
		let ordinary: ImageJob | undefined;
		let videoTaken = running(true) >= caps.video;
		function startOrdinary() {
			if (!ordinary || videoTaken) return;
			// A recovery reply or backoff expiry can make an older clip ready
			// during image admission. Compare the video heads again before reserving.
			if (pairs && (again || now() >= nextEligibility)) {
				again = true;
				return "refresh";
			}
			const job = ordinary;
			ordinary = undefined;
			if (reserveLegacyWriter("video")) {
				videoTaken = true;
				begin(job);
			}
		}
		for (const job of due) {
			if (extensionDisabled(job) || active.has(job.id) || recovery.has(job.id)) continue;
			// Leave authentic fixture work paused. A stripped claim must still
			// reach the staging check that refuses it before reserving space.
			if (isSharedOriginal(job.id) && pausedSharedVersion(job)) {
				const sign = await installation.use(availableReviewSignerIn);
				if (sign && validSharedClaim(job, sign, "replay")) continue;
			}
			if (expired(job, time)) {
				if (!sets.deferred(job.id) || (job.save_due !== null && job.save_due <= time))
					begin(job, true);
			} else if (job.task_id && originalRetryUntil(job) <= time) {
				await saves.staleLink(job.id, job.task_id, time, job);
				deliveries.delete(job.id);
			} else {
				// Paused and key-less jobs wait for Refresh or stay as they are; nothing polls.
				if (isReadPaused(job.pause_reason) || !canRead(job)) {
					if (requiresSaveInputProof(job) && (await saves.stopUnverifiedVideoSave(job, time)))
						deliveries.delete(job.id);
					continue;
				}
				if (capturesFor(job.id) || !isVideoJob(job)) staged.set(job.id, { job });
				else {
					if (videoTaken || ordinary) capped = true;
					ordinary ??= job;
					if (job.expires_at !== null) nextEligibility = Math.min(nextEligibility, job.expires_at);
				}
			}
		}
		for (const job of manual) {
			if (extensionDisabled(job) || sharedClosed(job)) continue;
			if (job.retry_expires !== null)
				nextEligibility = Math.min(nextEligibility, job.retry_expires);
			if (job.retry_due > time) {
				nextEligibility = Math.min(nextEligibility, job.retry_due);
				continue;
			}
			if (canRead(job)) staged.set(job.id, { job, revision: job.retry_revision });
			else await saves.cancelMissing(job.id, job.retry_revision);
		}
		type PairCandidate = { job: ImageJob; member: PairSlot };
		const charges: { position: number; job_id: string; pair?: PairCandidate }[] =
			await staging.queued([...staged.keys()]);
		if (pairs && paired) {
			for (const { job, end, positions: all, readAfter } of paired) {
				if (shutdown.signal.aborted) return;
				if (time >= end) {
					if (recovering.has(job.id)) continue;
					await saves.expirePairStaged(job.id, time);
					pairs.discard(job.id);
					continue;
				}
				const positions = all.filter((m) => m.end > time);
				if (
					positions.length !== all.length &&
					!recovering.has(job.id) &&
					(await saves.expirePairStaged(job.id, time))
				)
					again = true;
				for (const member of positions) {
					waiting.push(member.end);
					// A refused recovery may leave this damage retry without a source.
					if (member.previousRevision && member.due > time) waiting.push(member.due);
				}
				if (
					!positions.some((m) => m.due < m.end && !m.blocked && priorReady(m)) ||
					!canRead(job) ||
					isReadPaused(job.pause_reason)
				)
					continue;
				// Only the tracker knows whether this job was pending at startup.
				// A recovery read covers both positions, including any in backoff.
				if (!positions.some((m) => pairs.ready(job, m, time))) {
					// A concurrent Refresh can advance the source clock outside this scan.
					const floor = pairs.clockFloor(job.id);
					if (time < floor) waiting.push(Math.max(time + 1000, floor));
					if (
						!reopened.has(job.id) ||
						recovering.has(job.id) ||
						readyPairs.some((row) => row.job_id === job.id)
					)
						continue;
					if (readAfter > time) waiting.push(readAfter);
					else if (!shutdown.signal.aborted) {
						// No network wait in fill. Pause this job's local work
						// until the recovery snapshot is consumed.
						let shouldWake = false;
						const read = pairs
							.recover(job.id, { time, onRollback: retryFill })
							.then(async () => {
								// A refused read may have raced a new provider or per-job cooldown.
								const spent = !(await pairs.pendingRead(job.id));
								// Measure the rolling gate at the scan time. It may have
								// reopened between refusing the read and this check.
								shouldWake =
									spent ||
									((await scanPairs(time, job.id))?.[0]?.readAfter ?? 0) > time ||
									positions.some((member) => member.end <= now()) ||
									pendingPairs.some(
										(row) =>
											row.job_id === job.id &&
											((verifyAfter.get(pairReview(row)) ?? Infinity) <= now() ||
												("retiring" in row &&
													(row.retiring.retirement.retryDue !== undefined ||
														row.retiring.retirement.classifiedAt !== undefined) &&
													!scheduledRetirement(row.retiring.job, row.retiring, now()))),
									);
							})
							.catch(retryFill)
							.finally(() => {
								recovering.delete(job.id);
								if (inspectAfterRead.delete(job.id) || shouldWake) wake();
							});
						recovering.set(job.id, read);
					}
					continue;
				}
				for (const member of positions) {
					if (!priorReady(member) || member.blocked || !pairs.ready(job, member, time)) continue;
					if (member.due > time) {
						nextEligibility = Math.min(nextEligibility, member.due);
						continue;
					}
					const pair = { job, member };
					charges.push({ position: member.rank, job_id: job.id, pair });
				}
			}
			charges.sort((a, b) => a.position - b.position);
		}
		// An active clip can finish while an image is reserving space. Rebuild
		// the video order before admitting a younger writer into that space.
		const needsRefresh = (at: number) =>
			at >= nextEligibility || (!!pairs && videoTaken && running(true) < caps.video);
		const canSchedule = (job: ImageJob, member: 0 | PairSlot) => {
			const position = member === 0 ? 0 : member.position;
			// Paused rows in staging must not block the next eligible writer.
			const key = position ? pairKey(job.id, position) : job.id;
			if (active.has(key) || cleaning.has(key) || !canRead(job)) return false;
			const video = position ? position === 1 : isVideoJob(job);
			if (member) {
				if (
					captureStops.has(key) ||
					!priorReady(member) ||
					!pairs?.ready(job, member, pairClock(job.id))
				)
					return false;
			} else {
				if (extensionDisabled(job) || (sharedClosed(job) && !staged.has(job.id))) return false;
				if (video && !capturesFor(job.id)) return false;
			}
			if (video ? !videoTaken : running(false) < caps.image) return true;
			capped = true;
			return false;
		};
		for (const { job_id: id, pair } of charges) {
			if (shutdown.signal.aborted) return;
			const candidate = staged.get(id);
			const job = pair?.job ?? candidate?.job;
			const position = pair?.member.position ?? 0;
			if (!job || !canSchedule(job, pair?.member ?? 0)) continue;
			if (
				(position ? position === 1 : isVideoJob(job)) &&
				ordinary &&
				(pair
					? (ordinary.save_due ?? Infinity) < pair.member.due ||
						(ordinary.save_due === pair.member.due &&
							(ordinary.created_at < job.created_at ||
								(ordinary.created_at === job.created_at && ordinary.id < id)))
					: due.indexOf(ordinary) < due.indexOf(job))
			) {
				if (startOrdinary() === "refresh") return;
				if (videoTaken) {
					capped = true;
					continue;
				}
			}
			if (pair) {
				let handedOff = false;
				const stop = new AbortController();
				// Rollback releases the registration here. After commit beginPair
				// owns it through asynchronous partial-file cleanup.
				const admitted = await saves.claimPairStaged(
					{
						job,
						position: pair.member.position,
						previousRevision: pair.member.previousRevision,
						generation: pair.member.generation,
						cause: pair.member.cause,
					},
					{
						clock: () => pairClock(job.id),
						priorUnchanged: pair.member.previousRevision
							? priors.get(pair.member.previousRevision)
							: undefined,
						limit: stagingLimit,
						canSchedule,
						refresh: (at, slot) =>
							needsRefresh(at) ||
							slot.rank !== pair.member.rank ||
							slot.due !== pair.member.due ||
							slot.tries !== pair.member.tries,
						reserveWriter(token) {
							if (shutdown.signal.aborted) return;
							const transfer = `${job.id}/${stopKey({ ...pair.member, token })}`;
							entry.captureWriters.add(token);
							entry.pairTransfers.set(transfer, stop);
							return () => {
								if (!handedOff) {
									entry.pairTransfers.delete(transfer);
									releaseWriter(token);
								}
							};
						},
					},
				);
				if (admitted === "refresh") {
					again = true;
					return;
				}
				if (admitted === "capacity") break;
				if (admitted) {
					if (position === 1) videoTaken = true;
					handedOff = true;
					beginPair(admitted, stop);
				}
				continue;
			}
			const revision = candidate?.revision;
			// A capture trial reserves no separate video slot during export.
			// Account for an ordinary extension writer at its own D6 limit.
			const extension = isExtensionClaim(job);
			const captures = extension ? undefined : capturesFor(id);
			const single = isProductionOriginal(id);
			const set = single ? null : contractSetSave(job.contract);
			const positioned = single ? null : contractPositionedSave(job.contract, job);
			// Positions transfer in order. Only replacements still need staging
			// when the next body starts. First captures already own their bytes.
			const count = positioned?.count ?? set?.count ?? 1;
			const prior = captures && count > 1 ? await captures.originals.list(id) : [];
			const slots = set
				? setCaptureSlots(
						count,
						prior,
						revision === undefined ? undefined : await storage.setMembers(id, revision),
					)
				: 1 + prior.filter((row) => row.position < count).length;
			const captureBytes = captures && captures.transferBytes * slots;
			let bytes: number;
			if (extension) bytes = videoByteLimit;
			else if (!single && hasLayerBinding(job)) {
				// All originals may coexist with the complete Gallery copy.
				const { save, delivery } = qualifiedLayers();
				bytes =
					save.count * (delivery.capture.bytes + save.limits.bytes) + save.limits.metadataBytes;
			} else if (positioned) {
				// Each layer becomes a staged copy only after its candidate retires.
				// Larger candidates can coexist with earlier copies during verification.
				const { bytes: layer, metadataBytes } = positioned.limits;
				const excess = Math.max(0, (captureLimits?.bytes ?? 0) - layer);
				bytes = Math.max(captureBytes ?? 0, count * layer + metadataBytes + prior.length * excess);
			} else if (set) bytes = captureBytes ?? namedProfile(set.profile).bytes * count;
			else bytes = captureBytes ?? galleryProfile(job.provider, job.model, job.operation).bytes;
			const token = crypto.randomUUID();
			if (bytes > stagingLimit) {
				// A request that can never fit cannot block the queue or start a provider read.
				if (revision !== undefined) await saves.cancelMissing(id, revision);
				else if (await saves.claim(job, token, time)) {
					// A retry that cannot fit still owes publication of earlier captures.
					if (set && (await capturedSets?.stop(job, token))) again = true;
					else await saves.hold(id, token, "unsupported", time);
				}
				continue;
			}
			const admitted = await saves
				.claimStaged(id, token, {
					expected: job,
					bytes,
					limit: stagingLimit,
					clock: now,
					canSchedule,
					// Register the actual writer under the claim fence through reconciliation.
					reserveWriter() {
						if (!captures) return reserveLegacyWriter({ token, bytes });
						entry.captureWriters.add(token);
						return true;
					},
					revision,
					refresh: (current) =>
						needsRefresh(now()) || hasLayerBinding(job) !== hasLayerBinding(current),
				})
				.catch((error) => {
					releaseWriter(token);
					throw error;
				});
			if (!admitted || typeof admitted === "string") releaseWriter(token);
			if (admitted === "refused") {
				deliveries.delete(id);
				continue;
			}
			if (admitted === "refresh") {
				again = true;
				return;
			}
			// Leave room for the oldest eligible waiter. A smaller request cannot overtake it.
			if (admitted === "capacity") break;
			if (admitted) {
				if (isVideoJob(admitted)) videoTaken = true;
				begin(admitted, false, { token, revision });
			}
		}
		// A staged capacity wait must not consume the independent video allowance.
		if (!shutdown.signal.aborted) startOrdinary();
		await staging.prune();
		clearTimeout(timer);
		const next = Math.min(nextEligibility, ...waiting);
		if (nextEligibility <= now()) again = true;
		else if (next !== Infinity && !shutdown.signal.aborted)
			// A far due time (such as a long Retry-After) wakes early and looks again.
			timer = setTimeout(wake, Math.min(Math.max(0, next - now()), timerLimit)).unref();
	}

	function wake() {
		if (!started || shutdown.signal.aborted) return;
		if (pass) {
			again = true;
			return;
		}
		pass = (async () => {
			try {
				do {
					again = false;
					await fill();
				} while (again && !shutdown.signal.aborted);
			} catch {
				retryFill();
			} finally {
				pass = undefined;
			}
		})();
	}

	return {
		/** Start (or look again) after startup recovery counted crashed attempts. */
		start() {
			entry.captureOnly = !!trial;
			started = true;
			wake();
		},
		/** The tracking handoff after a status read committed (never awaited by it). */
		deliver(id: string, delivery: ResultDelivery | null) {
			if (
				shutdown.signal.aborted ||
				(delivery && "extension" in delivery && !extensionEnabled(installation))
			)
				return;
			// Each set handoff merges into the pending one, keeping the newest usable link per position.
			const pending = deliveries.get(id);
			// A later Refresh cannot renew the completion URL during a deferred Save.
			if (delivery && !(isProductionOriginal(id) && pending))
				deliveries.set(
					id,
					pending && "set" in pending && "set" in delivery
						? observed(pending, delivery)
						: "jobId" in delivery
							? Object.freeze({ ...delivery })
							: delivery,
				);
			wake();
		},
		async retryPreview(id: string, revision?: string) {
			const captures = capturesFor(id);
			if (!captures || shutdown.signal.aborted) return false;
			if (revision !== undefined) {
				const original = await captures.originals.get(id, 1, shutdown.signal, revision);
				if (!original?.available || original.classification !== "verified") return false;
			}
			if (
				shutdown.signal.aborted ||
				!(await saves.retryPreview(id, now(), storage.retireUnavailableFile, revision))
			)
				return false;
			wake();
			return true;
		},
		/** Restore a verified single locally. Only a download needs a fresh status read. */
		async retry(id: string) {
			if (shutdown.signal.aborted) return false;
			// The original key must still decrypt, as the Jobs retry flag requires.
			const job = await jobs.get(id);
			if (!job || extensionDisabled(job) || sharedClosed(job) || !(await readability())(job))
				return false;
			const reviewed = hasOriginalClaim(job);
			const captures = capturesFor(id);
			if (reviewed && !(await captures?.permits(job))) return false;
			// Inspect changed identities outside the retry transaction. Its revision
			// fence and the local classifier recheck the selected copy before use.
			const original =
				captures &&
				!job.save_hold &&
				job.operation !== layerOperation &&
				!isKlingSet(job) &&
				!contractSetSave(job.contract)
					? await captures.originals.get(id, 1, shutdown.signal)
					: null;
			const verified =
				original?.available && original.classification === "verified" ? original : undefined;
			if (!(await saves.retry(job, now, storage.retireUnavailableFile, verified))) return false;
			// A paused video writer can outlive its claim, even with no cached URL.
			// Fence it on commit even if the two phases share a timestamp.
			const writer = active.get(id);
			if (writer && isOriginalVideoId(id)) writer.superseded = true;
			deliveries.delete(id);
			await sets.discard(id);
			wake();
			return true;
		},
		/**
		 * Retry missing positions: queue one status read and a fetch of only the set's unavailable
		 * positions, while the links may still work. Never a submission.
		 */
		async retryMissing(id: string) {
			if (shutdown.signal.aborted) return false;
			const job = await jobs.get(id);
			if (
				!job ||
				active.has(id) ||
				!(await permitsSet(job)) ||
				!contractSetSave(job.contract) ||
				!(await readability())(job)
			)
				return false;
			const header = await storage.setHeader(id);
			if (
				!header ||
				shutdown.signal.aborted ||
				!(await saves.queueMissing(job, header.setAttempt, now))
			)
				return false;
			wake();
			return true;
		},
		/** Every job whose Retry missing positions is queued or running now. */
		async missingRetries() {
			const queued = await saves.missingRetryIds();
			return new Set([
				...queued.map(({ job_id }) => job_id),
				...[...active].filter(([, entry]) => entry.missing).map(([id]) => id),
			]);
		},
		/** Whether a set's provider links have expired, so Download again cannot recover it. */
		async linksExpired(id: string) {
			const job = await jobs.get(id);
			const end =
				job &&
				(contractSetSave(job.contract) ||
					hasLayerBinding(job) ||
					contractPositionedSave(job.contract, job))
					? linksExpireAt(job)
					: null;
			return end !== null && end <= now();
		},
		/** Look again now, as after a key change, so retained members a new key cannot read go. */
		recheck: () => wake(),
		/** "Saving k of N" for a set whose try is running. */
		progress: (id: string) => capturedSets?.progress(id) ?? sets.progress(id),
		/** Remove committed its intent: cancel the positioned attempt and discard retained set members. */
		async discard(id: string) {
			pairs?.discard(id);
			removalRetries.delete(id);
			if (pairs)
				for (const position of [1, 2] as const) {
					const key = pairKey(id, position);
					captureStops.get(key)?.abort();
					for (const revision of verifyAfter.keys())
						if (revision.startsWith(`${key}/`)) verifyAfter.delete(revision);
				}
			captureStops.get(id)?.abort();
			verifyAfter.delete(id);
			deliveries.delete(id);
			const positioned = positionedAttempts.get(id);
			if (positioned) await positioned.cancel();
			await sets.discard(id);
			wake();
		},
		/** Bytes retained by sets waiting between tries (tests). */
		retainedBytes: () => sets.charged(),
		/** Resolves once no attempt is running (tests). */
		async idle() {
			while (pass || active.size || classifying || recovering.size) {
				await classifying;
				await pass;
				await Promise.all(recovering.values());
				await Promise.all([...active.values()].map((entry) => entry.done));
				await Bun.sleep(1);
			}
		},
		/** Stop admission, abort transfers and wait for the running pass and active attempts to end. */
		async close() {
			shutdown.abort(new Error("Siluet is stopping."));
			clearTimeout(timer);
			clearTimeout(recheck);
			while (pass || active.size || classifying || recovering.size) {
				await classifying;
				await pass;
				await Promise.all(recovering.values());
				await Promise.all([...active.values()].map((entry) => entry.done));
			}
			deliveries.clear();
			pairs?.clear();
			await sets.close();
			entry.captureOnly = undefined;
			await recovery.close();
			// A refused cleanup leaves its durable charge for the next startup.
			for (const charge of await staging.charged().catch(() => [])) {
				if (recovery.has(charge.job_id)) continue;
				cleanupDue.delete(charge.job_id);
				await reconcile(charge, now(), []);
			}
			await staging.prune().catch(() => {});
		},
	};
}
