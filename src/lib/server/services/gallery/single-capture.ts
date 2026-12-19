import { type GalleryProfile, galleryProfile, largeProfile } from "../../../shared/gallery/limits";
import { type Classification, currentDelivery, currentOriginal } from "../../db/gallery-original";
import { type ImageJob, isVideoJob } from "../../db/image-job-store";
import { blockWanRedirects } from "../../db/job-result-links";
import { availableReviewSignerIn } from "../../db/review-signature";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import { finishSingleCapture, holdSinglePreview } from "../../db/save-intent";
import { originalLinkExpiresAt, saveExpired } from "../jobs/result-window";
import type { OriginalDelivery } from "../jobs/tracking";
import {
	hasOriginalClaim,
	isProductionOriginal,
	permitsCapture,
} from "../queue/contracts/original-claim";
import { seedreamPreview } from "../queue/contracts/seedream-delivery";
import { sharedDistinctOutput } from "../queue/contracts/shared-video-claim";
import { isSharedOriginal, reviewSigner } from "../queue/review-signature";
import type { VideoDelivery } from "../video-media/download";
import { TruncatedVideoError, UnsupportedVideoError } from "../video-media/errors";
import { type VideoProfile, videoByteLimit } from "../video-media/limits";
import { readVideoFile, type verifyVideoFile } from "../video-media/verify-video";
import { type CaptureBudget, captureDiskFull, captureOriginal } from "./capture";
import type { Transport } from "./download";
import { checkMember, fileIdentity } from "./file-integrity";
import { imageRefusal } from "./image-refusal";
import { deliveryRevision, originalStorage } from "./original-storage";
import type { createSlots } from "./slots";
import type { galleryStorage } from "./storage";
import { UnsupportedGalleryImage, type verifyImage } from "./verify-image";

export class StaleResultLink extends Error {}

type Preview =
	Awaited<ReturnType<typeof verifyImage>> | Awaited<ReturnType<typeof verifyVideoFile>>;
type Result<T = Preview> =
	Exclude<Classification, { classification: "verified" }> | { classification: "verified"; info: T };
type ImageResult = Result<Awaited<ReturnType<typeof verifyImage>>> & {
	signature?: string | null;
	unchanged?: () => Promise<boolean>;
};
type Original = Awaited<ReturnType<ReturnType<typeof originalStorage>["pending"]>>[number];

function videoRefusal(error: UnsupportedVideoError): Result {
	const detail = error.detail;
	if (error.reason === "webm") return { classification: "unsupported", reason: "format" };
	if (detail === "presented duration") return { classification: "unsupported", reason: "duration" };
	if (detail === "video sample entry" || detail === "audio sample entry")
		return { classification: "unsupported", reason: "codec" };
	if (detail === "picture size" || detail === "HEVC picture size")
		return { classification: "unsupported", reason: "dimensions" };
	return { classification: "unsupported", reason: "profile" };
}

export function singleCaptures(
	installation: RuntimeInstallation,
	limits: CaptureBudget,
	options: {
		signal: AbortSignal;
		transport: Transport;
		storage: ReturnType<typeof galleryStorage>;
		videoStopped: (id: string, attempt: string, linkExpiry?: number) => Promise<boolean>;
		videoProfile: (job: ImageJob) => Promise<VideoProfile>;
		verification: ReturnType<typeof createSlots>;
		verify: typeof verifyImage;
		now: () => number;
		backoff: readonly [number, number];
	},
) {
	const { signal, storage, videoProfile, verification, verify } = options;
	const originals = originalStorage(installation);
	const signer = () => reviewSigner(installation);
	const permits = (job: ImageJob) =>
		isProductionOriginal(job.id)
			? installation.use(async (db) => !!(await currentOriginal(db, job)))
			: permitsCapture(job, limits, signer);
	// Rebuild the comparison from the sealed job for each attempt. A transient
	// handoff cannot grant access to any input or redirect back to one.
	async function sharedOutput(job: ImageJob) {
		const distinctOutput = sharedDistinctOutput(
			job,
			await installation.use(availableReviewSignerIn),
		);
		if (!distinctOutput) throw new UnsupportedGalleryImage();
		return {
			distinctOutput,
			onInputRedirect: (chain: readonly string[]) => blockWanRedirects(installation, job, chain),
		};
	}
	// A missing read is conclusive only if the file is still absent at settlement.
	function assertRead(result: { signature?: string | null }, signature: string) {
		signal.throwIfAborted();
		if (result.signature !== undefined && result.signature !== signature)
			throw new Error("The captured original changed during verification.");
	}
	// The claim may have changed while waiting for the decoder or reading the file.
	async function checkReview(reviewed: ImageJob) {
		if (
			!(await installation.use(
				async (db) =>
					(await currentDelivery(db, reviewed)) &&
					(!isProductionOriginal(reviewed.id) || !!(await currentOriginal(db, reviewed))),
			))
		)
			throw new Error("The reviewed delivery changed before verification.");
	}
	async function classify(
		job: ImageJob,
		row: Original,
	): Promise<Result & { signature?: string | null }> {
		const reviewed = hasOriginalClaim(job) ? job : undefined;
		if (
			reviewed &&
			(row.kind !== (isVideoJob(job) ? "video" : "image") ||
				row.revision !==
					deliveryRevision(reviewed, row.writing_attempt, row.position, row.digest) ||
				!(await permits(job)))
		)
			return { classification: "unsupported", reason: "profile" };
		if (row.kind === "video") {
			if (row.size > videoByteLimit) return { classification: "unsupported", reason: "size" };
			const profile = await videoProfile(job);
			const checked = await checkMember(
				row.path,
				row,
				videoByteLimit,
				false,
				signal,
				async (file): Promise<Result> => {
					if (reviewed) await checkReview(reviewed);
					try {
						const { info } = await readVideoFile(file, profile, () => signal.throwIfAborted());
						return { classification: "verified", info };
					} catch (error) {
						if (error instanceof TruncatedVideoError)
							return { classification: "damaged", reason: "container" };
						if (error instanceof UnsupportedVideoError) return videoRefusal(error);
						throw error;
					}
				},
			);
			return checked?.result
				? { ...checked.result, signature: fileIdentity(checked.identity) }
				: { classification: "damaged", reason: "container", signature: null };
		}
		const profile = isProductionOriginal(job.id)
			? seedreamPreview
			: galleryProfile(job.provider, job.model, job.operation);
		return image(row, profile, reviewed);
	}

	async function image(
		row: Original,
		profile: GalleryProfile,
		reviewed?: ImageJob,
	): Promise<ImageResult> {
		if (row.size > profile.bytes) return { classification: "unsupported", reason: "size" };
		return verification.run<ImageResult>(signal, async () => {
			const checked = await checkMember(row.path, row, profile.bytes, true, signal);
			if (!checked?.bytes) return { classification: "damaged", reason: "decode", signature: null };
			const { bytes } = checked;
			const read = { signature: fileIdentity(checked.identity), unchanged: checked.unchanged };
			if (reviewed) await checkReview(reviewed);
			if (profile === largeProfile) Bun.gc(true);
			try {
				const info = await verify(bytes, profile);
				return { classification: "verified", info, ...read };
			} catch (error) {
				return { ...imageRefusal(error, bytes), ...read };
			}
		});
	}
	return {
		image,
		assertRead,
		originals,
		permits,
		pending: originals.pending,
		transferBytes: limits.bytes,
		async transfer(
			job: ImageJob,
			attempt: string,
			delivery: (VideoDelivery & { expiresAt?: number }) | OriginalDelivery,
			transferSignal: AbortSignal,
			member?: { position: number; previousRevision?: string },
		) {
			const video = isVideoJob(job);
			if (video) await videoProfile(job); // Refuse malformed stored bounds before requesting bytes.
			const previousRevision = member
				? member.previousRevision
				: (await originals.get(job.id, 1))?.revision;
			const source = video
				? {
						kind: "video" as const,
						...delivery,
						...(isSharedOriginal(job.id) && (await sharedOutput(job))),
					}
				: { kind: "image" as const, url: delivery.url };
			const reviewed = hasOriginalClaim(job) ? job : undefined;
			const production = isProductionOriginal(job.id);
			async function authorize() {
				if (!reviewed) return;
				if (production) {
					const current = await installation.use((db) => currentOriginal(db, job, attempt));
					if (
						!current ||
						!("jobId" in delivery) ||
						delivery.observedAt < (current.submission_recorded_at ?? current.created_at)
					)
						throw new UnsupportedGalleryImage();
					const time = options.now();
					if (
						time < delivery.observedAt ||
						time >=
							Math.min(
								originalLinkExpiresAt(current, delivery.observedAt),
								originalLinkExpiresAt(job, delivery.observedAt),
							)
					)
						throw new StaleResultLink();
				} else if (
					!(await installation.use((db) => currentDelivery(db, reviewed, attempt))) ||
					(member && saveExpired(reviewed, options.now()))
				)
					throw new UnsupportedGalleryImage();
			}
			await authorize();
			// Recheck before each lookup and again after DNS. The downloader
			// masks transport errors, so retain the reason for a local refusal.
			let refused: unknown;
			async function stopped() {
				if (!reviewed) return !(await installation.use((db) => currentDelivery(db, job, attempt)));
				try {
					await authorize();
					return false;
				} catch (error) {
					refused = error;
					return true;
				}
			}
			const transport: Transport =
				reviewed && !production
					? {
							resolve: options.transport.resolve,
							async request(url, init) {
								await authorize();
								init.signal?.throwIfAborted();
								return options.transport.request(url, init);
							},
						}
					: options.transport;
			const file = await captureOriginal(
				installation,
				source,
				transport,
				transferSignal,
				limits,
				production || (!reviewed && !video)
					? stopped
					: video && !("jobId" in delivery)
						? () => options.videoStopped(job.id, attempt, delivery.expiresAt)
						: undefined,
			).catch((error: unknown) => {
				throw refused ?? error;
			});
			return originals.publish(
				{
					jobId: job.id,
					attempt,
					kind: source.kind,
					position: member?.position ?? 1,
					single: member === undefined,
					retryUntil:
						production && "jobId" in delivery
							? originalLinkExpiresAt(job, delivery.observedAt)
							: undefined,
					previousRevision,
					reviewed,
				},
				file,
			);
		},
		/** No result link or provider key is needed to classify already committed bytes. */
		async finish(job: ImageJob, row: Original) {
			const result = await classify(job, row);
			signal.throwIfAborted();
			let retry = false;
			let publicationFull = false;
			const commit = () =>
				originals.classify(row.revision, result, async (tx, retained, signature) => {
					// A failed link can change ctime. The second classification checks
					// the same revision and digest again before recording the hold.
					signal.throwIfAborted();
					if (!publicationFull) assertRead(result, signature);
					if (hasOriginalClaim(job) && !(await currentDelivery(tx, job)))
						throw new Error("The reviewed delivery changed during verification.");
					if (
						result.classification !== "unsupported" &&
						isProductionOriginal(job.id) &&
						!(await currentOriginal(tx, job))
					)
						throw new Error("The verified claim is no longer current.");
					retry = await finishSingleCapture(
						tx,
						job,
						retained === "damaged",
						options.now(),
						options.backoff,
					);
					if (retained !== "verified" || result.classification !== "verified") return;
					if (publicationFull) return holdSinglePreview(tx, job.id);
					try {
						await storage.publishCaptured(tx, row, signature, result.info);
					} catch (error) {
						publicationFull = captureDiskFull(error);
						throw error;
					}
				});
			try {
				await commit();
			} catch (error) {
				if (!publicationFull) throw error;
				// SQLite can roll back the entire transaction on SQLITE_FULL.
				// Never write the hold outside a fresh classification transaction.
				await commit();
			}
			return retry;
		},
	};
}
