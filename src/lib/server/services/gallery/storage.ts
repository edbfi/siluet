import { lstat, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { isExtMediaJob } from "#lib/shared/media-catalog/seedance-ext.ts";
import type { SetSave } from "../../../shared/gallery/image-set";
import { permitsExtension } from "../../db/extension-read";
import * as items from "../../db/gallery-items";
import {
	canRemoveOriginals,
	currentDelivery,
	identifyCapture,
	originalName,
	pendingOriginalRemovals,
	retiringOriginals,
} from "../../db/gallery-original";
import { ordinaryOwner, pairOwners } from "../../db/gallery-ownership";
import {
	deletePositionedManifest,
	positionedHeader,
	writePositionedManifest,
} from "../../db/gallery-positioned";
import {
	deleteSetMembers,
	fileKey,
	gallerySetStore,
	type SavedMember,
	savedMembers,
	setMembers,
} from "../../db/gallery-set";
import {
	canReconcileStaging,
	galleryStagingStore,
	reconcileStagingCharge,
	type StagingCharge,
} from "../../db/gallery-staging";
import { currentCredential, type ImageJob } from "../../db/image-job-store";
import type { Installation, InstallationTransaction as Write } from "../../db/installation";
import { sameDelivery } from "../../db/job-delivery";
import { availableReviewSignerIn } from "../../db/review-signature";
import {
	extensionEnabled,
	isRuntimeInstallation,
	runtimeEntry,
} from "../../db/runtime-installation";
import type { UnavailableFile } from "../../db/save-intent";
import type { RecordEvent } from "../diagnostics/recorder";
import { closeAfterFailure } from "../media-staging/disk-space";
import { needsMediaProof } from "../queue/contracts/media-input";
import { videoInputGuard } from "../queue/contracts/poyo-input";
import { isExtensionClaim } from "../queue/contracts/seedance-extension";
import type { verifyVideoFile } from "../video-media/verify-video";
import { fileIdentity, linkCaptured } from "./file-integrity";
import {
	imageSetAttempt,
	memberName,
	memberPath,
	type SetPublisher,
	setFilename,
	unlinkUnreferenced,
} from "./image-set";
import {
	positionedAttempt,
	positionedFilename,
	positionedFiles,
	removePositionedFiles,
} from "./positioned-storage";
import {
	posterFilename,
	posterName,
	posterRevision,
	publishPoster,
	readPoster,
} from "./poster-storage";
import { galleryEntries } from "./reads/entries";
import { filename, hash, originalPath, singleAvailable } from "./reads/files";
import { galleryReads } from "./reads/media";
import { verifiedSetReader } from "./reads/sets";
import type { verifyImage } from "./verify-image";

/** A publication either saved the result or lost its claim to Remove, a new key or restart. */
export type Publication = "saved" | "fenced";

type ImageInfo = Awaited<ReturnType<typeof verifyImage>>;
type VideoInfo = Awaited<ReturnType<typeof verifyVideoFile>>;

const singleFilename = /^gallery-[a-f0-9]{64}$/;
function imageFileJobHash(name: string) {
	if (singleFilename.test(name)) return name.slice("gallery-".length);
	if (setFilename.test(name)) return name.slice("gallery-set-".length, "gallery-set-".length + 64);
	return positionedFilename.exec(name)?.[1] ?? null;
}

const scratchName = /^video-[a-f0-9-]{36}\.part$/;
/** Log only the scratch file name; the next startup retries it. Diagnostics get no name. */
export function unremovedScratch(name: string, record?: RecordEvent) {
	console.error(`Unable to remove leftover video scratch ${name}.`);
	record?.({ type: "app.scratch.unremoved" });
}
export async function syncDirectory(path: string) {
	const handle = await open(path, "r");
	await handle.sync().catch((error: unknown) => closeAfterFailure(handle, error));
	await handle.close();
}

/** Re-authenticate the exact delivery in the same transaction that checks its writer. */
async function guardedOutput(tx: Write, job: ImageJob) {
	const ext = isExtMediaJob(job);
	// The seal over signed media also covers the business ID and the Save limit.
	const signed = needsMediaProof(job);
	if (
		!job.task_id ||
		(!signed && job.business_id !== (ext ? `siluet-${job.id}` : null)) ||
		job.video_terms === null ||
		(!signed &&
			job.provider === "toapis" &&
			job.save_seconds !== (ext && job.model === "seedance-2.5-ext" ? 30 : 15)) ||
		!job.save_attempt
	)
		return;
	const guard = videoInputGuard(job, await availableReviewSignerIn(tx));
	const output = guard?.distinctOutput;
	if (
		!output ||
		!(await tx.get(sql`SELECT 1 FROM image_job WHERE ${sameDelivery(job)}
		AND state='completed' AND save_attempt=${job.save_attempt} AND save_hold IS NULL AND ${currentCredential}`))
	)
		return;
	return { output, submittedFile: guard.submittedFile };
}

export function galleryStorage(installation: Installation, record?: RecordEvent) {
	const { directory, use } = installation;
	const sets = gallerySetStore(installation);
	const verified = verifiedSetReader(installation, sets);
	const staging = galleryStagingStore(installation);
	const pathFor = (id: string) => originalPath(directory, id);
	const locked = <T>(work: (tx: Write) => Promise<T>) =>
		use((db) => db.transaction(work, { behavior: "immediate" }));

	// The caller reconciles existing clips before publication. If another clip has
	// appeared since then, verify its cached identity without hashing under the write lock.
	async function existingPublication(tx: Write, row: items.GalleryRow | undefined) {
		if (row?.state === "deleting") return false;
		if (row?.state !== "saved") return;
		if (row.set_attempt) return true;
		const update = items.lockedUpdate(tx);
		if (row.mime === "video/mp4") return singleAvailable(directory, update, row, true);
		if (await positionedHeader(tx, row.job_id)) return true;
		if (await singleAvailable(directory, update, row)) return true;
	}
	// Retired posters are unreachable by revision. Startup retries leftover files.
	async function discardPoster(name: string) {
		await rm(join(directory, name), { force: true }).catch(() => {});
	}

	async function finishOriginalRemoval(tx: Write, id?: string) {
		const originals = await retiringOriginals(tx, id);
		for (const { revision } of originals)
			await rm(join(directory, originalName(revision)), { force: true });
		// Classification can roll back after linking the preview. Retire that
		// unowned name before committing removal, including on startup.
		for (const job of new Set(originals.map((row) => row.job_id))) {
			if (!(await items.galleryRow(tx, job))) await rm(pathFor(job), { force: true });
		}
		if (originals.length) await syncDirectory(directory);
		return originals.length > 0;
	}

	async function finishRemoval(tx: Write, row: items.GalleryRow) {
		const id = row.job_id;
		verified.discard(id);
		if (row.mime === "video/mp4") await discardPoster(posterName(row));
		if (await positionedHeader(tx, id)) {
			await removePositionedFiles(directory, id);
			await deletePositionedManifest(tx, id);
		} else if (row.set_attempt) {
			for (const member of savedMembers(await setMembers(tx, id, row.set_attempt)))
				await rm(memberPath(directory, id, member), { force: true });
			await deleteSetMembers(tx, id);
		} else {
			await rm(pathFor(id), { force: true });
		}
		await syncDirectory(directory);
		await items.finishRemoval(tx, id);
	}

	/**
	 * Fence, decide against the committed row, write, then retire the replaced revision's files
	 * after commit. Each unlink first checks the committed revision does not reference the file.
	 */
	function setPublisher(
		id: string,
		token: string,
		decide: (previous: items.GalleryRow | undefined) => "write" | "kept" | "fenced",
		complete: (tx: Write) => Promise<boolean> = (tx) => items.fence(tx, id, token),
	): SetPublisher {
		return async (write, set, seeds) => {
			let retired: SavedMember[] = [];
			let wrote = false;
			const result = await locked<Publication>(async (tx) => {
				if (!(await complete(tx))) return "fenced";
				const previous = await items.galleryRow(tx, id);
				const decision = decide(previous);
				if (decision !== "write") return decision === "kept" ? "saved" : "fenced";
				if (previous?.set_attempt)
					retired = savedMembers(await setMembers(tx, id, previous.set_attempt));
				await write(tx);
				wrote = true;
				return "saved";
			}).catch(async (error): Promise<Publication> => {
				// A lost commit reply can still publish the exact replacement and retire its predecessor.
				if (await sets.published(id, token).catch(() => false)) {
					wrote = true;
					return "saved";
				}
				throw error;
			});
			if (wrote) {
				const members = savedMembers(set.members);
				verified.published(id, token, seeds, members, retired);
				const kept = new Set(
					members.map((member) => fileKey(member.writingAttempt, member.position)),
				);
				await unlinkUnreferenced(
					installation,
					id,
					retired.filter((member) => !kept.has(fileKey(member.writingAttempt, member.position))),
				);
			}
			return result;
		};
	}

	// A poster must never trigger digest recovery or open the original for reading.
	async function posterRow(tx: Pick<Write, "get">, id: string) {
		const row = await items.galleryMedia(tx, id);
		if (row?.mime !== "video/mp4" || row.state !== "saved") return null;
		const stat = await lstat(pathFor(id), { bigint: true }).catch(() => null);
		return stat?.isFile() &&
			stat.size === BigInt(row.size) &&
			fileIdentity(stat) === row.file_identity
			? row
			: null;
	}
	return {
		poster: (id: string) =>
			use(async (tx) => {
				const row = await posterRow(tx, id);
				return row ? readPoster(directory, row) : null;
			}),
		needsPoster: (id: string, revision: string) =>
			use(async (tx) => {
				const row = await posterRow(tx, id);
				return row && posterRevision(row) === revision && !(await readPoster(directory, row));
			}),
		savePoster: (id: string, revision: string, bytes: Buffer, signal: AbortSignal) =>
			locked(async (tx) => {
				const row = await posterRow(tx, id);
				signal.throwIfAborted();
				return row && posterRevision(row) === revision
					? publishPoster(directory, row, bytes)
					: false;
			}),
		/** The members a committed revision lists. */
		setMembers: sets.members,
		/** The committed set revision, if the job has a saved set. */
		setHeader: sets.header,
		intactMembers: verified.intactMembers,
		async recover() {
			// An orphan must be removed before admission unless there is a durable staging charge.
			// An unavailable single still has a Gallery owner if its old file cannot be removed.
			const charged = new Set((await staging.charged()).map(({ job_id }) => hash(job_id)));
			await locked(async (tx) => {
				await finishOriginalRemoval(tx);
				const owners = await pairOwners(tx);
				const protectedHashes = new Set(owners.map(({ id }) => hash(id)));
				const rows = await items.recoveryRows(tx);
				const published = new Set<string>();
				for (const { attempt } of owners) if (attempt) published.add(`video-${attempt}.part`);
				const unavailable = new Set<string>();
				for (const row of rows) {
					if (protectedHashes.has(hash(row.job_id))) {
						if (row.mime === "video/mp4") {
							published.add(posterName(row));
							published.add(`${posterName(row)}.part`);
						}
						continue;
					}
					if (row.state === "deleting") await finishRemoval(tx, row);
					else if (row.set_attempt) {
						// Each member's file keeps the name of the try that wrote it.
						for (const member of savedMembers(await setMembers(tx, row.job_id, row.set_attempt)))
							published.add(memberName(row.job_id, member.writingAttempt, member.position));
					} else {
						const positioned = await positionedHeader(tx, row.job_id);
						if (positioned) {
							for (const name of positionedFiles(row.job_id, positioned)) published.add(name);
						} else {
							const available = await singleAvailable(directory, items.lockedUpdate(tx), row);
							(available ? published : unavailable).add(filename(row.job_id));
							if (available && row.mime === "video/mp4" && (await readPoster(directory, row)))
								published.add(posterName(row));
						}
					}
				}
				for (const file of await readdir(directory, { withFileTypes: true })) {
					if (
						posterFilename.test(file.name) &&
						!published.has(file.name) &&
						(file.isFile() || file.isSymbolicLink())
					) {
						await discardPoster(file.name);
						continue;
					}
					const jobHash = imageFileJobHash(file.name);
					if (jobHash && protectedHashes.has(jobHash)) continue;
					if ((file.isFile() || file.isSymbolicLink()) && jobHash && !published.has(file.name)) {
						await rm(join(directory, file.name), { force: true }).catch((error: unknown) => {
							if (!charged.has(jobHash) && !unavailable.has(file.name)) throw error;
						});
					}
					// A disputed claim may still account for its scratch file.
					else if (scratchName.test(file.name) && !published.has(file.name))
						await rm(join(directory, file.name), { force: true }).catch(() =>
							unremovedScratch(file.name, record),
						);
				}
				await syncDirectory(directory);
			});
		},
		/** Called under Retry's write transaction while the unavailable row still owns this path. */
		async retireUnavailableFile(row: UnavailableFile) {
			try {
				if (row.mime === "video/mp4") await discardPoster(posterName(row));
				await rm(pathFor(row.job_id), { force: true });
				await syncDirectory(directory);
				return true;
			} catch {
				return false;
			}
		},
		/** Account for all a finished attempt's files before reducing its durable staging charge. */
		reconcileImageStaging(charge: StagingCharge, retained: readonly string[], bytes: number) {
			return locked(async (tx) => {
				if (
					charge.attempt &&
					isRuntimeInstallation(installation) &&
					runtimeEntry(installation).unsweptAttempts?.has(charge.attempt)
				)
					return false;
				if (!(await canReconcileStaging(tx, charge))) return false;
				const { job_id: id } = charge;
				const preserved = new Set(retained);
				const row = await items.galleryRow(tx, id);
				if (row?.set_attempt) {
					for (const member of savedMembers(await setMembers(tx, id, row.set_attempt)))
						preserved.add(memberName(id, member.writingAttempt, member.position));
				} else if (row) {
					const positioned = await positionedHeader(tx, id);
					if (positioned) for (const name of positionedFiles(id, positioned)) preserved.add(name);
					else preserved.add(filename(id));
				}
				const jobHash = hash(id);
				for (const name of await readdir(directory))
					if (imageFileJobHash(name) === jobHash && !preserved.has(name))
						await rm(join(directory, name), { force: true });
				// Earlier cleanup may already have unlinked the files. Persist those removals too.
				await syncDirectory(directory);
				await reconcileStagingCharge(tx, id, bytes);
				return true;
			});
		},
		/** The private scratch path of a claimed video attempt. */
		scratchPath: (token: string) => join(directory, `video-${token}.part`),
		...galleryEntries(installation, sets),
		...galleryReads(installation, sets, verified),
		positionedAttempt(id: string, token: string, count: number, reviewed?: ImageJob) {
			const save = positionedAttempt(directory, id, token, count);
			return {
				signal: save.signal,
				cancel: save.cancel,
				stage: save.stage,
				async publish(proceed: () => void) {
					const { header, members } = await save.finish();
					await syncDirectory(directory);
					return locked<Publication>(async (tx) => {
						if (reviewed && !(await currentDelivery(tx, reviewed, token))) return "fenced";
						if (!(await items.fence(tx, id, token))) return "fenced";
						const previous = await items.galleryWithPosition(tx, id);
						if (
							previous &&
							(!previous.positioned_attempt ||
								previous.state === "deleting" ||
								previous.set_attempt)
						)
							return "fenced";
						if (previous?.state === "saved") return "saved";
						// The charge outlives the swap. Reconciliation removes the retired files while
						// preserving the replacement named by the committed manifest.
						await writePositionedManifest(tx, id, header, members);
						proceed();
						return "saved";
					}).catch(async (error): Promise<Publication> => {
						if ((await use((db) => positionedHeader(db, id)).catch(() => null))?.attempt === token)
							return "saved";
						throw error;
					});
				},
			};
		},
		/** Automatic Save: publish under the claim's fence, never over a saved item. */
		imageSetAttempt(
			id: string,
			token: string,
			contract: SetSave,
			complete?: (tx: Write) => Promise<boolean>,
		) {
			return imageSetAttempt(
				installation,
				id,
				token,
				contract,
				setPublisher(
					id,
					token,
					(previous) => {
						if (previous?.state === "deleting") return "fenced";
						if (previous?.state === "saved") return "kept";
						return "write";
					},
					complete,
				),
				() => syncDirectory(directory),
			);
		},
		/**
		 * Retry missing positions: publish a new revision only while `revision` is still the
		 * committed one, carrying its saved members forward unchanged.
		 */
		missingAttempt(
			id: string,
			token: string,
			contract: SetSave,
			revision: string,
			complete?: (tx: Write) => Promise<boolean>,
		) {
			return imageSetAttempt(
				installation,
				id,
				token,
				contract,
				setPublisher(
					id,
					token,
					(previous) =>
						previous?.state === "saved" && previous.set_attempt === revision ? "write" : "fenced",
					complete,
				),
				() => syncDirectory(directory),
				true,
			);
		},
		/** Expose the verified bytes under the existing Gallery name without a second
		 * copy. This runs inside classification's transaction after the revision check. */
		async publishCaptured(
			tx: Write,
			captured: { job_id: string; path: string; size: number; digest: string; revision: string },
			verifiedIdentity: string,
			info: ImageInfo | VideoInfo,
		) {
			const id = captured.job_id;
			if (await items.galleryRow(tx, id)) throw new Error("Gallery already owns this result.");
			const path = pathFor(id);
			const stat = await linkCaptured(captured.path, path, verifiedIdentity, captured);
			try {
				const signature = fileIdentity(stat);
				await syncDirectory(directory);
				const { size, digest } = captured;
				if ("duration" in info) await items.saveVideo(tx, id, { ...info, size, digest }, signature);
				else await items.saveImage(tx, id, info, size, digest);
				await identifyCapture(tx, captured.revision, signature);
			} catch (error) {
				await rm(path, { force: true });
				throw error;
			}
		},
		publish(id: string, token: string, bytes: Buffer, info: ImageInfo) {
			return locked(async (tx): Promise<Publication> => {
				if (!(await items.fence(tx, id, token))) return "fenced";
				const existing = await existingPublication(tx, await items.galleryRow(tx, id));
				if (existing !== undefined) return existing ? "saved" : "fenced";
				const path = pathFor(id);
				// The write transaction excludes another publisher and the startup sweep.
				// Clear a partial write from an interrupted Save before reusing this name.
				await rm(path, { force: true });
				const file = await open(path, "wx", 0o600);
				try {
					try {
						await file.writeFile(bytes);
						await file.sync();
					} finally {
						await file.close();
					}
					await syncDirectory(directory);
					await items.saveImage(tx, id, info, bytes.length, hash(bytes));
					return "saved";
				} catch (error) {
					await rm(path, { force: true });
					throw error;
				}
			});
		},
		guardedOutput(job: ImageJob) {
			return use((db) => db.transaction((tx) => guardedOutput(tx, job)));
		},
		publishVideo(
			target: string | ImageJob,
			scratch: string,
			token: string,
			info: Omit<VideoInfo, "tracks"> & { size: number; digest: string },
		) {
			const id = typeof target === "string" ? target : target.id;
			return locked(async (tx): Promise<Publication> => {
				const extension = typeof target !== "string" && isExtensionClaim(target);
				if (
					typeof target !== "string" &&
					(target.save_attempt !== token ||
						!(extension
							? await permitsExtension(tx, target, "save", extensionEnabled(installation))
							: await guardedOutput(tx, target)))
				)
					return "fenced";
				if (!(await items.fence(tx, id, token, extension && extensionEnabled(installation))))
					return "fenced";
				const existing = await existingPublication(tx, await items.galleryRow(tx, id));
				if (existing !== undefined) return existing ? "saved" : "fenced";
				const path = pathFor(id);
				await rename(scratch, path);
				try {
					const signature = fileIdentity(await lstat(path, { bigint: true }));
					await syncDirectory(directory);
					await items.saveVideo(tx, id, info, signature);
					return "saved";
				} catch (error) {
					await rm(path, { force: true });
					throw error;
				}
			});
		},
		async remove(
			id: string,
			onRemovalCommitted?: (id: string) => Promise<void>,
			confirmation?: "remove" | "retry",
		) {
			// Commit deletion intent before unlink. Recovery completes either remaining step.
			// The hold keeps automatic Save from restoring the item; it fences any active attempt.
			const committed = await locked(async (tx) => {
				if (confirmation && !(await canRemoveOriginals(tx, id, confirmation))) return false;
				if (!(await items.beginRemoval(tx, id))) return false;
				verified.discard(id);
				return true;
			});
			if (!committed) return false;
			// Cancel in-memory Save after the intent commits, outside both storage transactions.
			if (onRemovalCommitted) await onRemovalCommitted(id);
			return locked(async (tx) => {
				if (!(await ordinaryOwner(tx, id))) return false;
				const removed = await finishOriginalRemoval(tx, id);
				if ((await pendingOriginalRemovals(tx, [id])).length)
					throw Error("Original removal still pending");
				const row = await items.galleryRow(tx, id);
				if (row?.state !== "deleting") return confirmation ? removed : true;
				await finishRemoval(tx, row);
				return true;
			});
		},
	};
}
