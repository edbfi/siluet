import { rm } from "node:fs/promises";
import { basename } from "node:path";
import type { SetSave } from "../../../shared/gallery/image-set";
import { isKlingSet } from "../../../shared/gallery/kling-image-set";
import { galleryProfile, largeProfile, namedProfile } from "../../../shared/gallery/limits";
import { layerOperation } from "../../../shared/gallery/positioned-layers";
import {
	galleryStagingStore,
	imageStagingLimit,
	type StagingCharge,
} from "../../db/gallery-staging";
import {
	type ImageJob,
	imageJobStore,
	isReadPaused,
	isVideoJob,
	type SaveHold,
} from "../../db/image-job-store";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import { saveBackoff, saveIntentStore, saveTryLimit } from "../../db/save-intent";
import {
	type C2Issuer,
	c2Issuers as historicalC2Issuers,
} from "../../providers/poyo/c2-qualification";
import type { RecordEvent } from "../diagnostics/recorder";
import { linksExpireAt } from "../jobs/result-window";
import type { ResultDelivery, SaveRead } from "../jobs/tracking";
import { contractC2Colour } from "../queue/c2-contract";
import { contractFrameAllowance, contractReader, contractSetSave } from "../queue/contract";
import { contractPositionedSave } from "../queue/positioned-contract";
import { reviewSigner } from "../queue/review-signature";
import { downloadVideo } from "../video-media/download";
import { UnsupportedVideoError } from "../video-media/errors";
import type { C2Colour } from "../video-media/hevc-vui";
import { saveProfile } from "../video-media/limits";
import { verifyVideoFile } from "../video-media/verify-video";
import { direct, downloadImage, type Transport } from "./download";
import { PositionedLinksExpired, savePositioned } from "./positioned-save";
import { createSetSave, observed, retentionLimit } from "./set-save";
import { createSlots } from "./slots";
import { galleryStorage, type Publication, unremovedScratch } from "./storage";
import { UnsupportedGalleryImage, verifyImage } from "./verify-image";

type AutoSaveDependencies = {
	/** One status read for this job under its cooldown, gate and key; never a submission. */
	readForSave: (id: string) => Promise<SaveRead>;
	/** Whether each job's original key is still current and readable. */
	readability: () => Promise<(job: ImageJob) => boolean>;
	now?: () => number;
	transport?: Transport;
	transferImage?: typeof downloadImage;
	transferVideo?: typeof downloadVideo;
	frameAllowanceFor?: typeof contractFrameAllowance;
	/** Resolves the colour from an authenticated historical C2 claim. C2 has no live issuer. */
	c2ColourFor?: (job: ImageJob) => C2Colour | undefined;
	c2Issuers?: readonly C2Issuer[];
	verify?: typeof verifyImage;
	/** Delays before the second and third try of a failed download. */
	backoff?: readonly [number, number];
	/** Delay before looking again after a database write that records an outcome failed. */
	settleRetryDelay?: number;
	/** Bytes sets waiting between tries may retain together. */
	retentionBytes?: number;
	/** Shared allowance for image staging, including unfinished cleanup. */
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

/** A complete file outside the Gallery profile; another download cannot change it. */
function refusal(error: unknown): SaveHold | null {
	if (error instanceof UnsupportedGalleryImage) return "unsupported";
	if (error instanceof UnsupportedVideoError)
		return error.reason === "webm" ? "webm" : "unsupported";
	return null;
}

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
		readForSave,
		readability,
		now = Date.now,
		transport = direct,
		transferImage = downloadImage,
		transferVideo = downloadVideo,
		frameAllowanceFor = contractFrameAllowance,
		c2Issuers = historicalC2Issuers,
		c2ColourFor,
		verify = verifyImage,
		backoff = saveBackoff,
		settleRetryDelay = 30_000,
		retentionBytes = retentionLimit,
		stagingBytes = imageStagingLimit,
		record,
	}: AutoSaveDependencies,
) {
	const saves = saveIntentStore(installation);
	const readC2 =
		c2ColourFor ??
		(async (job: ImageJob) =>
			c2Issuers.length
				? contractC2Colour(await reviewSigner(installation), job, c2Issuers)
				: undefined);
	const staging = galleryStagingStore(installation);
	const stagingLimit = Math.min(stagingBytes, imageStagingLimit);
	const jobs = imageJobStore(installation);
	const storage = galleryStorage(installation, record);
	const deliveries = new Map<string, ResultDelivery>();
	const active = new Map<
		string,
		{ video: boolean; token: string; done: Promise<void>; missing: boolean; transfer: boolean }
	>();
	const shutdown = new AbortController();
	const verification = createSlots(1);
	const sets = createSetSave({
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
		const end = job.operation === layerOperation ? linksExpireAt(job) : job.expires_at;
		return end !== null && end <= at;
	};
	const running = (video: boolean) =>
		[...active.values()].filter((attempt) => attempt.transfer && attempt.video === video).length;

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

	async function publish(job: ImageJob, token: string, delivery: ResultDelivery) {
		const { signal } = shutdown;
		// A one-image job is never saved from a set delivery.
		if (!("url" in delivery)) throw new UnsupportedGalleryImage();
		if (!isVideoJob(job)) {
			// Poyo.ai kling-4.0-image's 8K profile, or the standard one (G13b).
			const profile = galleryProfile(job.provider, job.model, job.operation);
			const bytes = await transferImage(delivery.url, transport, signal, profile);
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
		// A malformed stored limit fails before any transfer, not after a download.
		const c2Colour =
			job.provider === "poyo" && job.model === "seedance-2.5" && job.operation === "text-to-video"
				? await readC2(job)
				: undefined;
		const profile = saveProfile(job.save_seconds, frameAllowanceFor(job), c2Colour);
		const path = storage.scratchPath(token);
		try {
			const bytes = await transferVideo(delivery, path, transport, signal);
			// The limit the job was reviewed and claimed with (D6); null keeps the legacy rule.
			const info = await verifyVideoFile(path, profile, undefined, () => signal.throwIfAborted());
			signal.throwIfAborted();
			return await storage.publishVideo(job.id, path, token, { ...bytes, ...info });
		} finally {
			// Publication renames the scratch away; any other outcome discards only this attempt's file.
			await rm(path, { force: true }).catch(() => unremovedScratch(basename(path), record));
		}
	}

	/**
	 * Resolves false when the intent was no longer claimable, so nothing changed. `expiring` claims
	 * a set whose links expired before its due time, to publish what it kept.
	 */
	async function attempt(id: string, token: string, expiring = false, admitted?: ImageJob) {
		const job =
			admitted ??
			(expiring ? await saves.claimExpired(id, token, now()) : await saves.claim(id, token, now()));
		if (!job) return false;
		const taken = deliveries.get(id);
		let delivery = taken;
		// The link a try deferred under this claim keeps for the next one.
		let keep: ResultDelivery | undefined;
		let contract: SetSave | null = null;
		let positionedSave: PositionedAttempt | undefined;
		try {
			shutdown.signal.throwIfAborted();
			contract = setContract(job);
			const positioned = contractPositionedSave(job.contract, job);
			if (job.operation === layerOperation && !positioned) throw new UnsupportedGalleryImage();
			// Remove can finish while Download again is still waiting for its status read.
			if (positioned) {
				positionedSave = storage.positionedAttempt(id, token, positioned.count);
				positionedAttempts.set(id, positionedSave);
			}
			const signal = positionedSave
				? AbortSignal.any([shutdown.signal, positionedSave.signal])
				: shutdown.signal;
			if (expired(job)) {
				// A set with retained members publishes them; anything else expires as before.
				const finished = contract && (await sets.expire(id, token));
				if (finished?.kind === "published")
					await settlePublication(id, token, finished.publication);
				else await settling(saves.expire(id, token, now()));
				return true;
			}
			if (!delivery) {
				const read = await readForSave(id);
				signal.throwIfAborted();
				if (read.kind === "expired" && contract) {
					const finished = await sets.expire(id, token);
					if (finished?.kind === "published") {
						await settlePublication(id, token, finished.publication);
						return true;
					}
				}
				// A read that ran without a usable link ends in Download failed: D9 allows no further read.
				if (read.kind === "cooldown")
					await settling(saves.defer(id, token, read.until, job.save_tries));
				else if (read.kind === "paused") await settling(saves.release(id, token));
				else if (read.kind === "expired") await settling(saves.expire(id, token, now()));
				else if (read.kind === "failed") await settling(saves.hold(id, token, "failed", now()));
				if (read.kind !== "delivered") return true;
				delivery = read.delivery;
			}
			if (contract) {
				if (!("set" in delivery)) throw new UnsupportedGalleryImage();
				const tries = job.save_tries + 1;
				// A ToAPIs link carries its expiry; a Poyo.ai one has none (expires_at NULL).
				const latest = (await jobs.get(id))?.expires_at ?? job.expires_at;
				const result = await sets.run(
					id,
					token,
					contract,
					delivery,
					tries >= saveTryLimit,
					() => latest !== null && latest <= now(),
				);
				if (result.kind === "published") await settlePublication(id, token, result.publication);
				else if (result.kind === "expired") await settling(saves.expire(id, token, now()));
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
						signal,
						transferImage,
						transport,
						verification,
						expired: () => expired(job),
					}),
				);
			} else await settlePublication(id, token, await publish(job, token, delivery));
		} catch (error) {
			// Shutdown and Remove never count as a failure.
			if (shutdown.signal.aborted || positionedSave?.signal.aborted)
				await saves.release(id, token).catch(() => {});
			else if (error instanceof SettleFailure) throw error;
			else if (error instanceof PositionedLinksExpired)
				await settling(saves.expire(id, token, now()));
			else {
				const hold = refusal(error);
				const tries = job.save_tries + 1;
				if (hold) await saves.hold(id, token, hold, now(), contract ? tries : undefined);
				else if (tries >= saveTryLimit) await saves.hold(id, token, "failed", now(), saveTryLimit);
				else if ((await saves.defer(id, token, now() + backoff[tries - 1], tries)) === "done")
					keep = delivery;
			}
		} finally {
			positionedAttempts.delete(id);
			// A saved, held, expired or fenced attempt forgets its signed link, so a fenced one
			// cannot hand it to Download again. A newer handoff's link stays.
			if (deliveries.get(id) === taken) deliveries.delete(id);
			if (keep && !positionedSave?.signal.aborted && !deliveries.has(id)) deliveries.set(id, keep);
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

	/** Retry missing positions: one status read, then only the unavailable positions. */
	async function attemptMissing(job: ImageJob, token: string, asked: string) {
		const { id } = job;
		// The links may expire while the request waits for a slot or during its status read.
		const expiry = (end: number | null) => () => end !== null && end <= now();
		let cooldown: number | undefined;
		try {
			if (shutdown.signal.aborted) return true;
			const contract = contractSetSave(job.contract);
			const revision = await storage.setHeader(id);
			// Remove and Download again retire the revision the owner asked about.
			if (!contract || !revision || revision.setAttempt !== asked || setContract(job) === null)
				return true;
			if (expiry(linksExpireAt(job))()) return true;
			const read = await readForSave(id);
			if (shutdown.signal.aborted) return true;
			// A cooldown or the provider gate: run again when it ends, without counting a try.
			if (read.kind === "cooldown") cooldown = read.until;
			if (read.kind !== "delivered" || !("set" in read.delivery)) return true;
			// A ToAPIs read may record a new expiry.
			const expired = expiry(linksExpireAt((await jobs.get(id)) ?? job));
			await sets.missing(id, token, contract, revision, read.delivery, expired);
		} finally {
			// Success already cleared the claim; every other outcome gives it back without a try.
			if (cooldown === undefined) await saves.release(id, token);
			else await saves.deferMissing(id, token, asked, cooldown, now());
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
				: attempt(job.id, token, expiring, admission && job)
		)
			// A failed database write gives the claim back so the intent is claimable or retryable
			// again; if this write fails too, the next pass clears it, or startup counts it as a try.
			// It looks again only after a delay, so a failing database is not retried in a loop and a
			// quiet one is not left waiting.
			.catch(() => saves.release(job.id, token).then(nothing, nothing).finally(retryFill))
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
			if (
				await storage.reconcileImageStaging(
					charge,
					retained.map(({ staged }) => basename(staged)),
					bytes,
				)
			) {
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

	async function fill() {
		// A claim whose release failed belongs to no running attempt; clear it in this process.
		await saves.clearAbandoned([...active.values()].map((entry) => entry.token));
		if (shutdown.signal.aborted) return;
		// Drop retained members when Remove, a new key or a hold stopped Save. Expiry can
		// still publish retained members even while staging cleanup is blocked.
		const retained = sets.ids();
		const readable = retained.length ? await readability() : undefined;
		for (const id of retained) {
			if (active.has(id)) continue;
			const job = await jobs.get(id);
			if (!job || job.save_hold || job.save_due === null || (!expired(job) && !readable?.(job)))
				await sets.discard(id);
		}
		const cleaning = new Set<string>();
		const waiting: number[] = [];
		for (const charge of await staging.charged()) {
			if (shutdown.signal.aborted) return;
			if (await reconcile(charge, now(), waiting)) cleaning.add(charge.job_id);
		}

		// Cleanup can take long enough for an older retry to become due.
		const time = now();
		const due = await saves.pendingSaves(time);
		const manual = await saves.missingRequests(time);
		if (shutdown.signal.aborted) return;
		const canRead = readable ?? (due.length || manual.length ? await readability() : nothing);
		if (shutdown.signal.aborted) return;
		capped = false;
		const images = new Map<string, { job: ImageJob; revision?: string }>();
		let nextEligibility = (await saves.nextDue(time)) ?? Infinity;
		if (shutdown.signal.aborted) return;
		for (const job of due) {
			if (active.has(job.id)) continue;
			if (expired(job, time)) {
				if (!sets.deferred(job.id) || (job.save_due !== null && job.save_due <= time))
					begin(job, true);
			} else {
				// Paused and key-less jobs wait for Refresh or stay as they are; nothing polls.
				if (isReadPaused(job.pause_reason) || !canRead(job)) continue;
				if (!isVideoJob(job)) images.set(job.id, { job });
				else if (running(true) >= caps.video) {
					capped = true;
				} else begin(job);
			}
		}
		for (const job of manual) {
			if (job.retry_expires !== null)
				nextEligibility = Math.min(nextEligibility, job.retry_expires);
			if (job.retry_due > time) {
				nextEligibility = Math.min(nextEligibility, job.retry_due);
				continue;
			}
			if (canRead(job)) images.set(job.id, { job, revision: job.retry_revision });
			else await saves.cancelMissing(job.id, job.retry_revision);
		}
		const charges = await staging.queued([...images.keys()]);
		const refresh = () => now() >= nextEligibility;
		const canSchedule = (job: ImageJob) =>
			!active.has(job.id) && !cleaning.has(job.id) && canRead(job);
		for (const { job_id: id } of charges) {
			if (shutdown.signal.aborted) return;
			const candidate = images.get(id);
			if (!candidate || !canSchedule(candidate.job)) continue;
			if (running(false) >= caps.image) {
				capped = true;
				break;
			}
			const { job, revision } = candidate;
			const set = contractSetSave(job.contract);
			const positioned = contractPositionedSave(job.contract, job);
			const bytes = positioned
				? positioned.count * positioned.limits.bytes + positioned.limits.metadataBytes
				: set
					? namedProfile(set.profile).bytes * set.count
					: galleryProfile(job.provider, job.model, job.operation).bytes;
			const token = crypto.randomUUID();
			if (bytes > stagingLimit) {
				// A request that can never fit cannot block the queue or start a provider read.
				if (revision !== undefined) await saves.cancelMissing(id, revision);
				else if (await saves.claim(id, token, time))
					await saves.hold(id, token, "unsupported", time);
				continue;
			}
			const admitted = await saves.claimImage(id, token, {
				bytes,
				limit: stagingLimit,
				clock: now,
				canSchedule,
				revision,
				refresh,
			});
			if (admitted === "refresh") {
				again = true;
				return;
			}
			// Leave room for the oldest eligible waiter. A smaller request cannot overtake it.
			if (admitted === "capacity") break;
			if (admitted) begin(admitted, false, { token, revision });
		}
		await staging.prune();
		clearTimeout(timer);
		const next = Math.min(nextEligibility, ...waiting);
		if (next !== Infinity && !shutdown.signal.aborted)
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
			started = true;
			wake();
		},
		/** The tracking handoff after a status read committed (never awaited by it). */
		deliver(id: string, delivery: ResultDelivery | null) {
			if (shutdown.signal.aborted) return;
			// Each set handoff merges into the pending one, keeping the newest usable link per position.
			const pending = deliveries.get(id);
			if (delivery)
				deliveries.set(
					id,
					pending && "set" in pending && "set" in delivery ? observed(pending, delivery) : delivery,
				);
			wake();
		},
		/** Retry download or Download again: one fresh status read, never a submission. */
		async retry(id: string) {
			if (shutdown.signal.aborted) return false;
			// The original key must still decrypt, as the Jobs retry flag requires.
			const job = await jobs.get(id);
			if (
				!job ||
				!(await readability())(job) ||
				!(await saves.retry(id, now(), storage.retireUnavailableFile))
			)
				return false;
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
			if (!job || active.has(id) || !contractSetSave(job.contract) || !(await readability())(job))
				return false;
			const header = await storage.setHeader(id);
			if (
				!header ||
				shutdown.signal.aborted ||
				!(await saves.queueMissing(id, header.setAttempt, now))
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
				job && (contractSetSave(job.contract) || contractPositionedSave(job.contract, job))
					? linksExpireAt(job)
					: null;
			return end !== null && end <= now();
		},
		/** Look again now, as after a key change, so retained members a new key cannot read go. */
		recheck: () => wake(),
		/** "Saving k of N" for a set whose try is running. */
		progress: (id: string) => sets.progress(id),
		/** Remove committed its intent: cancel the positioned attempt and discard retained set members. */
		async discard(id: string) {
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
			while (pass || active.size) {
				await pass;
				await Promise.all([...active.values()].map((entry) => entry.done));
				await Bun.sleep(1);
			}
		},
		/** Stop admission, abort transfers and wait for the running pass and active attempts to end. */
		async close() {
			shutdown.abort(new Error("Siluet is stopping."));
			clearTimeout(timer);
			clearTimeout(recheck);
			while (pass || active.size) {
				await pass;
				await Promise.all([...active.values()].map((entry) => entry.done));
			}
			deliveries.clear();
			await sets.close();
			// A refused cleanup leaves its durable charge for the next startup.
			for (const charge of await staging.charged().catch(() => [])) {
				cleanupDue.delete(charge.job_id);
				await reconcile(charge, now(), []);
			}
			await staging.prune().catch(() => {});
		},
	};
}
