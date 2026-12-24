import { type SQL, sql, TransactionRollbackError } from "drizzle-orm";
import { klingSetKey } from "../../shared/gallery/kling-image-set";
import { layerOperation } from "../../shared/gallery/positioned-layers";
import { capture } from "../services/queue/contracts/original-delivery";
import { requiresSaveInputProof, videoInputGuard } from "../services/queue/contracts/poyo-input";
import { isExtensionClaim } from "../services/queue/contracts/seedance-extension";
import { pausedSharedVersion } from "../services/queue/contracts/shared-video-binding";
import { validSharedClaim } from "../services/queue/contracts/shared-video-claim";
import { isProductionOriginal } from "../services/queue/review-signature";
import { permitsExtension } from "./extension-read";
import { extensionMarker, extensionWorkEnabled } from "./extension-trial";
import { currentOriginal, pendingOriginalRemovals, queueSinglePreview } from "./gallery-original";
import { ordinaryGallery } from "./gallery-ownership";
import {
	cancelMissingRetry,
	chargeStagedSave,
	enqueueImageSave,
	reconcileStagingCharge,
	roomForStagedSave,
} from "./gallery-staging";
import {
	currentCredential,
	finalSetOutcomeSql,
	type ImageJob,
	isVideoJob,
	noGalleryItemSql,
	retryableSql,
	type SaveHold,
	unpausedSql,
	videoJobSql,
} from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import { linksClosed } from "./job-result-links";
import { pairSettlement, seedanceSettlement } from "./pair-settlement";
import { type CanSchedule, pairStaging, type SeedanceReady, seedanceStaging } from "./pair-staging";
import { availableReviewSignerIn } from "./review-signature";
import { extensionEnabled } from "./runtime-installation";
import { saveBackoff, saveTryLimit } from "./save-retry";
import { localSetWork } from "./set-capture";
import {
	expiredSave as expired,
	linksEnd,
	liveLinks,
	missingPositions,
	originalClaimSql,
	pairMarkerPresent,
	productionId,
	saveEnd,
	saveIntentEnabled,
	sharedOriginal,
	singleSaveEnabled,
} from "./set-retry";

// A committed offline replacement stays private until Remove. Its writer
// ended before publication and no build will classify or promote it. Drop
// only its own reservation, leaving both durable files and the job intact.
async function releaseTrialReplacements(tx: InstallationTransaction) {
	const pending = await tx.all<ImageJob>(sql`SELECT image_job.* FROM gallery_staging s
		JOIN gallery_original o ON o.job_id=s.job_id AND o.writing_attempt=s.attempt
		JOIN image_job ON image_job.id=s.job_id
		WHERE s.media_position=0 AND o.candidate=1 AND o.kind='video' AND ${sharedOriginal} AND NOT ${pairMarkerPresent}
		AND image_job.state='completed' AND image_job.save_attempt IS NULL
		AND NOT EXISTS (SELECT 1 FROM gallery_original_removal WHERE job_id=s.job_id)`);
	if (!pending.length) return;
	const sign = await availableReviewSignerIn(tx);
	if (!sign) return;
	for (const job of pending) {
		if (!pausedSharedVersion(job) || !validSharedClaim(job, sign, "replay")) continue;
		await reconcileStagingCharge(tx, job.id, 0);
	}
}

export type UnavailableFile = { job_id: string; mime: string; saved_at: number; digest: string };

export { saveBackoff, saveTryLimit } from "./save-retry";

/** An outcome the claimed attempt recorded, or `fenced` when Remove or restart took it back. */
export type SaveOutcome = "done" | "fenced";

const ordinaryCharge = (token: string) => sql`EXISTS (SELECT 1 FROM gallery_staging
	WHERE job_id=image_job.id AND media_position=0 AND attempt=${token})`;

const watchExpiry = sql`(NOT ${videoJobSql} OR ${originalClaimSql})`;

// A cached URL can expire before a deferred transfer is eligible. Keep
// this timer after a restart loses the in-memory handoff.
const linkCutoff = sql`(CASE WHEN ${productionId} AND json_type(save_outcome,'$.retryUntil')='integer'
	THEN json_extract(save_outcome,'$.retryUntil') END)`;

type MissingRequest = ImageJob & {
	retry_revision: string;
	retry_due: number;
	retry_expires: number | null;
};

const previewDisk = JSON.stringify({ reason: "disk", preview: true });

/** Shared by the Jobs snapshot and the write fence for a lost single Gallery link. */
export const previewRevisionSql = sql`SELECT o.revision FROM gallery_original o
	JOIN image_job ON image_job.id=o.job_id WHERE o.job_id=gallery_image.job_id
	AND gallery_image.state='unavailable' AND gallery_image.set_attempt IS NULL
	AND NOT EXISTS (SELECT 1 FROM gallery_positioned p WHERE p.job_id=o.job_id)
	AND NOT ${pairMarkerPresent} AND image_job.state='completed'
	AND image_job.save_hold IS NULL AND image_job.save_due IS NULL AND image_job.save_attempt IS NULL
	AND image_job.operation IS NOT ${layerOperation} AND image_job.operation IS NOT ${klingSetKey.operation}
	AND CASE WHEN json_valid(image_job.contract)
		THEN json_type(image_job.contract,'$.save') IS NULL ELSE image_job.contract IS NULL END
	AND o.position=1 AND o.candidate=0 AND o.available=1 AND o.classification='verified'
	AND o.digest=gallery_image.digest AND o.size=gallery_image.size
	AND (o.kind='video')=(gallery_image.mime='video/mp4')
	AND NOT EXISTS (SELECT 1 FROM gallery_original c WHERE c.job_id=o.job_id AND c.candidate=1)`;

/** Keep the verified original even when publishing its Gallery link fails.
 * Never commit a partially written manifest alongside the hold. */
export async function holdSinglePreview(tx: InstallationTransaction, id: string) {
	const held = await tx.get(sql`UPDATE image_job SET save_hold='failed',save_outcome=${previewDisk}
		WHERE id=${id} AND state='completed' AND save_attempt IS NULL AND save_hold IS NULL AND save_due IS NULL
		AND NOT ${pairMarkerPresent} AND NOT EXISTS (SELECT 1 FROM gallery_image WHERE job_id=image_job.id) RETURNING id`);
	if (!held) throw new Error("Cannot hold this preview.");
}

/** A captured body no longer needs a provider. Only a damaged delivery may
 * re-arm D9, within its remaining budget and the original credential's authority. */
export async function finishSingleCapture(
	tx: InstallationTransaction,
	job: ImageJob,
	damaged: boolean,
	now: number,
	backoff: readonly [number, number],
) {
	// A local retry can discover file damage but cannot authorize a download.
	const outcome = job.save_outcome === null ? null : JSON.parse(job.save_outcome);
	const local = outcome?.preview === true;
	// Expiry can discard the cached URL while the committed file waits for a decoder.
	// A refused replacement can also leave a damaged primary behind.
	const blocked =
		damaged &&
		isProductionOriginal(job.id) &&
		(!Number.isSafeInteger(outcome?.retryUntil) ||
			outcome.retryUntil <= now ||
			!(await currentOriginal(tx, job)));
	const tries = damaged && !local ? Math.min(saveTryLimit, job.save_tries + 1) : 0;
	const later = !blocked && tries && tries < saveTryLimit ? now + backoff[tries - 1] : null;
	const row = await tx.get<{
		save_due: number | null;
	}>(sql`UPDATE image_job SET save_tries=${tries},
		save_outcome=CASE WHEN ${later} IS NOT NULL AND ${productionId} THEN save_outcome END,phase_changed_at=${now},
		save_due=CASE WHEN ${currentCredential} AND ${retryableSql(now)} THEN ${later} END,
		save_hold=CASE WHEN ${damaged} AND (${later} IS NULL OR NOT ${currentCredential} OR NOT (${retryableSql(now)})) THEN 'failed' END
		WHERE id=${job.id} AND state='completed' AND save_attempt IS NULL AND save_hold IS NULL AND save_due IS NULL
		AND ${singleSaveEnabled} RETURNING save_due`);
	if (!row) throw new Error("The capture is no longer current.");
	return row.save_due !== null;
}

// Passing the reviewed job also fences terms that may have changed during an async check.
function saveTarget(target: string | ImageJob) {
	return typeof target === "string"
		? { id: target, current: sql`id=${target}` }
		: { id: target.id, current: sameDelivery(target) };
}

async function unverifiedVideoInput(tx: Pick<InstallationTransaction, "get">, job: ImageJob) {
	return (
		requiresSaveInputProof(job) &&
		!videoInputGuard(job, await availableReviewSignerIn(tx))?.distinctOutput
	);
}

function stagingEligibility(installation: Installation) {
	const enabled = () =>
		sql`(${saveIntentEnabled} AND ${extensionWorkEnabled(extensionEnabled(installation))})`;
	// A layer can commit after the classifier's scan. Check again in the claim
	// transaction, including its FIFO check, before admitting any replacement.
	const waiting = () => sql`image_job.state='completed' AND image_job.save_due IS NOT NULL
		AND image_job.save_hold IS NULL AND image_job.save_attempt IS NULL AND ${enabled()} AND ${noGalleryItemSql}
		AND (image_job.operation IS NOT ${layerOperation} OR NOT EXISTS (
			SELECT 1 FROM gallery_original WHERE job_id=image_job.id AND classification='pending' AND available=1))`;
	const claimable = (now: number) => sql`${waiting()} AND image_job.save_due<=${now}`;
	const automaticStaged = (now: number) =>
		sql`${claimable(now)} AND NOT ${expired(now)}
			AND ${unpausedSql} AND ${currentCredential}`;

	const missingTarget = (revision?: string | SQL) =>
		sql`${missingPositions(revision)} AND image_job.save_attempt IS NULL`;

	const missingClaimable = (now: number, revision?: string | SQL) =>
		sql`${missingTarget(revision)} AND ${enabled()} AND ${liveLinks(now)} AND ${unpausedSql} AND ${currentCredential}`;

	const queuedMissing = (now: number, revision?: string) =>
		sql`EXISTS (SELECT 1 FROM gallery_missing_retry r WHERE r.job_id=image_job.id AND r.due<=${now}
			AND ${missingClaimable(now, sql`r.revision`)}
			${revision === undefined ? sql.empty() : sql`AND r.revision=${revision}`})`;

	async function earlierOrdinary(
		tx: InstallationTransaction,
		id: string,
		position: 0 | 1 | 2,
		now: number,
		canSchedule: CanSchedule,
	) {
		const earlier = await tx.all<ImageJob>(sql`SELECT image_job.* FROM gallery_staging s
			JOIN image_job ON image_job.id=s.job_id
			WHERE s.media_position=0 AND s.position<(
				SELECT position FROM gallery_staging WHERE job_id=${id} AND media_position=${position})
				AND s.attempt IS NULL AND (${automaticStaged(now)} OR ${queuedMissing(now)})`);
		return earlier.some((job) => canSchedule(job, 0));
	}
	return {
		enabled,
		waiting,
		claimable,
		automaticStaged,
		missingTarget,
		missingClaimable,
		queuedMissing,
		earlierOrdinary,
	};
}

export function seedancePairWriters(
	installation: Installation,
	enabled: () => boolean,
	ready: SeedanceReady,
) {
	return {
		...seedanceSettlement(installation, enabled),
		...seedanceStaging(
			installation,
			enabled,
			stagingEligibility(installation).earlierOrdinary,
			ready,
		),
	};
}

/** The durable intent, hold and attempt fence behind automatic Save (D9). */
export function saveIntentStore(installation: Installation, offlinePair?: () => boolean) {
	const { use } = installation;
	const {
		enabled,
		waiting,
		claimable,
		automaticStaged,
		missingTarget,
		missingClaimable,
		queuedMissing,
		earlierOrdinary,
	} = stagingEligibility(installation);
	const { earlierStaged, ...pairs } = pairStaging(installation, offlinePair, earlierOrdinary);

	/**
	 * Every outcome applies only to the attempt that still holds the job, under its current key
	 * and with no hold, as publication does. A replaced key or changed sealed delivery
	 * gets the claim back unchanged.
	 */
	async function settle(target: string | ImageJob, token: string, changes: SQL, tries?: number) {
		const { id, current } = saveTarget(target);
		const row = await use(async (db) => {
			const update = sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL, ${changes}
				WHERE ${current} AND ${enabled()} AND save_attempt=${token} AND save_hold IS NULL AND ${currentCredential}
				RETURNING id`;
			// A failed read can race loss of the draft handoff without changing
			// the job row. Authenticate it under the same lock as the try charge.
			const done =
				typeof target !== "string" && tries !== undefined && isExtensionClaim(target)
					? await db.transaction(
							async (tx) =>
								target.save_attempt === token &&
								(await permitsExtension(tx, target, "save", extensionEnabled(installation)))
									? tx.get(update)
									: undefined,
							{ behavior: "immediate" },
						)
					: await db.get(update);
			if (!done)
				await db.run(
					sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL
						WHERE id=${id} AND save_attempt=${token} AND NOT ${pairMarkerPresent}`,
				);
			return done;
		});
		return (row ? "done" : "fenced") satisfies SaveOutcome;
	}
	return {
		...pairs,
		...pairSettlement(installation, offlinePair),
		/** A pause can release the claim before its writer stops. Keep the link
		 * only for the same pending intent, even if Refresh already resumed it.
		 * A recovery read can set the first cutoff after the claim. Retry
		 * starts another phase even if Refresh already set its cutoff. */
		interrupted(job: ImageJob, token: string) {
			return use((db) =>
				db.get(sql`SELECT 1 FROM image_job WHERE ${sameDelivery(job)}
				AND ${waiting()} AND ${currentCredential} AND phase_changed_at IS ${job.phase_changed_at}
				AND ${linkCutoff} IS NOT NULL
				AND ${ordinaryCharge(token)}`),
			);
		},
		/** The same Save may still be in backoff or waiting for a slot. Losing
		 * its URL must never turn it into a recovery read. */
		async staleLink(id: string, task: string, now: number, observed?: ImageJob) {
			if (!isProductionOriginal(id)) return;
			return use((db) =>
				db.transaction(
					async (tx) => {
						const hold = (await currentOriginal(tx, id)) ? "failed" : "unsupported";
						await tx.run(sql`UPDATE image_job SET save_due=NULL,save_hold=${hold},phase_changed_at=${now}
							WHERE id=${id} AND task_id=${task} AND ${waiting()} AND NOT ${expired(now)}
							${observed ? sql`AND ${sameDelivery(observed)} AND save_outcome IS ${observed.save_outcome}` : sql.empty()}`);
					},
					{ behavior: "immediate" },
				),
			);
		},
		/** Due, unclaimed intents and expired waiters, oldest first. */
		pendingSaves(now: number) {
			return use((db) =>
				db.all<ImageJob>(
					sql`SELECT * FROM image_job WHERE ${waiting()} AND NOT COALESCE((${localSetWork(now)}),0)
						AND (save_due<=${now} OR ${linkCutoff}<=${now} OR (${watchExpiry} AND ${expired(now)})) ORDER BY save_due, created_at, id`,
				),
			);
		},
		/** A paused or keyless Save cannot reach the worker's transfer check. */
		stopUnverifiedVideoSave(job: ImageJob, now: number) {
			return use(async (db) => {
				if (!(await unverifiedVideoInput(db, job))) return false;
				return db.transaction(
					async (tx) => {
						if (!(await unverifiedVideoInput(tx, job))) return false;
						const stopped =
							await tx.get(sql`UPDATE image_job SET save_due=NULL,save_hold='unsupported',phase_changed_at=${now}
							WHERE ${sameDelivery(job)} AND ${claimable(now)} RETURNING id`);
						return !!stopped;
					},
					{ behavior: "immediate" },
				);
			});
		},
		/** The earliest later time an unclaimed intent becomes due or a watched link expires. */
		async nextDue(now: number) {
			const row = await use((db) =>
				db.get<{ due: number | null }>(sql`SELECT MIN(due) AS due FROM (
					SELECT save_due AS due FROM image_job WHERE ${waiting()} AND save_due>${now}
					UNION ALL
					SELECT ${linkCutoff} AS due FROM image_job WHERE ${waiting()} AND ${linkCutoff}>${now}
					UNION ALL
					SELECT ${saveEnd} AS due FROM image_job WHERE ${waiting()}
						AND ${watchExpiry} AND ${saveEnd}>${now}
				)`),
			);
			return row?.due ?? null;
		},
		claim(target: string | ImageJob, token: string, now: number) {
			const { current } = saveTarget(target);
			return use((db) =>
				db.get<ImageJob>(sql`UPDATE image_job SET save_attempt=${token}, save_claimed_at=${now}
					WHERE ${current} AND ${claimable(now)}
					AND (NOT ${extensionMarker} OR ${unpausedSql}) RETURNING *`),
			);
		},
		/** A staging reservation and its Save fence become durable together, before any transfer. */
		claimStaged(
			id: string,
			token: string,
			{
				expected,
				bytes,
				limit,
				clock,
				canSchedule,
				reserveWriter,
				revision,
				refresh,
			}: {
				expected?: ImageJob;
				bytes: number;
				limit: number;
				clock: () => number;
				canSchedule: CanSchedule;
				reserveWriter?: () => boolean;
				revision?: string;
				refresh?: (job: ImageJob) => boolean;
			},
		) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const room = await roomForStagedSave(tx, id, bytes, limit);
						const now = clock();
						const eligible =
							revision === undefined ? automaticStaged(now) : queuedMissing(now, revision);
						const job = await tx.get<ImageJob>(
							sql`SELECT * FROM image_job WHERE id=${id} AND ${eligible}`,
						);
						if (!job) return;
						// Recheck the identity used to size this reservation before taking a slot.
						if (
							expected &&
							!(await tx.get(
								sql`SELECT 1 FROM image_job WHERE id=${id} AND ${sameDelivery(expected)}`,
							))
						)
							return "refresh" as const;
						if (
							!canSchedule(job, 0) ||
							(isProductionOriginal(id) && (revision !== undefined || bytes !== capture.bytes))
						)
							return;
						if (isProductionOriginal(id) && !(await currentOriginal(tx, job))) {
							await tx.run(
								sql`UPDATE image_job SET save_due=NULL,save_hold='unsupported',phase_changed_at=${now} WHERE id=${id}`,
							);
							return "refused" as const;
						}
						// Refresh and cooldown can make an older job eligible after the worker's scan.
						// No other status write can intervene between this check and the reservation.
						if ((await earlierStaged(tx, id, 0, now, canSchedule)) || refresh?.(job))
							return "refresh" as const;
						if (!room || (reserveWriter && !reserveWriter())) return "capacity" as const;
						if (offlinePair) {
							const end = clock();
							if (!Number.isSafeInteger(end) || end < now) return;
							if ((await earlierStaged(tx, id, 0, end, canSchedule)) || refresh?.(job))
								return "refresh" as const;
						}
						const claimed = await tx.get<ImageJob>(sql`UPDATE image_job
							SET save_attempt=${token}, save_claimed_at=${now} WHERE id=${id} RETURNING *`);
						if (!claimed || !(await chargeStagedSave(tx, id, token, bytes)))
							throw Error("Save charge was not recorded");
						// Only a pending request survives startup. An admitted request gets one status read.
						if (revision !== undefined) await cancelMissingRetry(tx, id);
						return claimed;
					},
					{ behavior: "immediate" },
				),
			);
		},
		/**
		 * A set whose links expired while it waited out a backoff or a read pause: claim it now to
		 * publish the members it kept, whatever its due time.
		 */
		claimExpired(id: string, token: string, now: number) {
			return use((db) =>
				db.get<ImageJob>(sql`UPDATE image_job SET save_attempt=${token}, save_claimed_at=${now}
					WHERE id=${id} AND ${waiting()} AND ${expired(now)} RETURNING *`),
			);
		},
		/** Try again at `until` with `tries` failures counted. */
		defer(
			target: string | ImageJob,
			token: string,
			until: number,
			tries: number,
			retryUntil?: number,
		) {
			const cutoff =
				retryUntil === undefined
					? sql.empty()
					: sql`, save_outcome=COALESCE(save_outcome,${JSON.stringify({ retryUntil })})`;
			return settle(
				target,
				token,
				sql`save_due=MAX(save_due,${until}), save_tries=${tries}${cutoff}`,
				tries,
			);
		},
		/**
		 * Save ends without a file at `now`. `outcome` records a set that saved no member: its
		 * counts and each position.
		 */
		hold(
			target: string | ImageJob,
			token: string,
			reason: SaveHold,
			now: number,
			tries?: number,
			outcome?: string,
		) {
			return settle(
				target,
				token,
				sql`save_due=NULL, save_hold=${reason}, save_tries=COALESCE(${tries ?? null},save_tries),
					save_outcome=${outcome ?? null}, phase_changed_at=${now}`,
				tries,
			);
		},
		/**
		 * Retry missing positions: claim a completed job whose set is saved and whose automatic
		 * Save has nothing pending. Its failures never count a try. The set's ending keeps its time
		 * until a publication replaces it; the claim records only when it started.
		 */
		claimMissing(id: string, token: string, now: number) {
			return use((db) =>
				db.get<ImageJob>(sql`UPDATE image_job SET save_attempt=${token}, save_claimed_at=${now}
					WHERE id=${id} AND ${missingClaimable(now)} RETURNING *`),
			);
		},
		/** Record a manual request and its place together, only for the revision the owner saw. */
		queueMissing(job: ImageJob, revision: string, clock: () => number) {
			const { id } = job;
			return use((db) =>
				db.transaction(
					async (tx) => {
						const now = clock();
						if (
							!(await tx.get(sql`SELECT 1 FROM image_job
							WHERE ${sameDelivery(job)} AND ${missingClaimable(now, revision)}`))
						)
							return false;
						await enqueueImageSave(tx, id);
						return Boolean(
							await tx.get(sql`INSERT INTO gallery_missing_retry(job_id,revision,due)
							VALUES (${id},${revision},${now}) ON CONFLICT(job_id) DO NOTHING RETURNING job_id`),
						);
					},
					{ behavior: "immediate" },
				),
			);
		},
		/** Give back a manual claim and retain its original place if its read met a cooldown. */
		deferMissing(id: string, token: string, revision: string, due: number, now: number) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						if (
							!(await tx.get(sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL
							WHERE id=${id} AND save_attempt=${token} AND NOT ${pairMarkerPresent} RETURNING id`))
						)
							return;
						await tx.run(sql`INSERT INTO gallery_missing_retry(job_id,revision,due)
							SELECT id,${revision},${due} FROM image_job WHERE id=${id}
							AND ${ordinaryCharge(token)} AND ${missingClaimable(now, revision)}`);
					},
					{ behavior: "immediate" },
				),
			);
		},
		/** Drop expired or retired requests even when their cooldown has not ended. */
		missingRequests(now: number) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						await tx.run(sql`DELETE FROM gallery_missing_retry AS r WHERE ${ordinaryGallery(sql`r.job_id`)} AND NOT EXISTS (
							SELECT 1 FROM image_job WHERE id=r.job_id AND ${missingTarget(sql`r.revision`)}
							AND ${liveLinks(now)} AND ${currentCredential} AND (r.due>${now} OR ${unpausedSql})
						)`);
						return tx.all<MissingRequest>(sql`SELECT image_job.*, r.revision AS retry_revision,
							r.due AS retry_due, ${linksEnd} AS retry_expires
							FROM gallery_missing_retry r JOIN image_job ON image_job.id=r.job_id WHERE ${enabled()}`);
					},
					{ behavior: "immediate" },
				),
			);
		},
		// After transfer the set's work marker keeps Jobs polling until local publication settles.
		missingRetryIds: () =>
			use((db) =>
				db.all<{ job_id: string }>(sql`SELECT r.job_id FROM gallery_missing_retry r
					JOIN image_job ON image_job.id=r.job_id WHERE ${enabled()}
					UNION ALL SELECT id FROM image_job
					WHERE ${enabled()} AND state='completed' AND save_hold IS NULL AND save_outcome IS NOT NULL
						AND json_type(save_outcome,'$.captureSet') IS 'text'
						AND json_type(save_outcome,'$.missing') IS 'text'`),
			),
		cancelMissing: (id: string, revision: string) =>
			use((db) => cancelMissingRetry(db, id, revision)),
		/**
		 * The provider's link has expired: nothing is left to download. Expiry is a row timestamp
		 * that needs no key, so a replaced or removed key cannot keep the intent pending.
		 */
		async expire(target: string | ImageJob, token: string, now: number) {
			const { id, current } = saveTarget(target);
			const row = await use(async (db) => {
				const done = await db.get(sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL,
					save_due=NULL, phase_changed_at=${now} WHERE ${current} AND save_attempt=${token} AND save_hold IS NULL
					AND ${enabled()} AND ${expired(now)} RETURNING id`);
				if (!done)
					await db.run(
						sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL
							WHERE id=${id} AND save_attempt=${token} AND NOT ${pairMarkerPresent}`,
					);
				return done;
			});
			return (row ? "done" : "fenced") satisfies SaveOutcome;
		},
		/** Shutdown, a read pause or a replaced key: give the attempt back without counting a try. */
		release(id: string, token: string) {
			return settle(id, token, sql`save_due=save_due`);
		},
		/**
		 * A crash during an automatic Save counts one try (D9). For a held, status-size paused
		 * or disabled trial job, only release the fence. Automatic Save has a due time, so a due-less claim
		 * with a set manifest is Retry missing positions, even if a Gallery read marked the set
		 * unavailable. That manual retry only loses its fence too.
		 */
		recoverCrashed(now: number, backoff: readonly [number, number] = saveBackoff) {
			const tries = sql`MIN(save_tries+1,${saveTryLimit})`;
			const captured = sql`(json_type(save_outcome,'$.captureSet') IS 'text')`;
			const failed = sql`${tries}>=${saveTryLimit} AND NOT ${captured}`;
			return use((db) =>
				db.transaction(
					async (tx) => {
						await releaseTrialReplacements(tx);
						// Before begin() clears save_due, the marker belongs to the previous try.
						// A new transfer replaces it. If the limit or expiry sends it to local
						// classification instead, stop prevents charging the same try twice.
						await tx.run(sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL, save_tries=${tries},
							save_outcome=CASE WHEN ${captured} THEN json_set(save_outcome,'$.stop',json('true'))
								WHEN ${productionId} THEN save_outcome END,
							save_hold=CASE WHEN ${failed} THEN 'failed' END,
							phase_changed_at=CASE WHEN ${failed} THEN ${now} ELSE phase_changed_at END,
							save_due=CASE WHEN ${tries}>=${saveTryLimit} THEN NULL
								ELSE MAX(COALESCE(save_due,0),
									${now}+CASE ${tries} WHEN 1 THEN ${backoff[0]} ELSE ${backoff[1]} END) END
							WHERE save_attempt IS NOT NULL AND save_hold IS NULL AND pause_reason IS NOT 'status-size'
								AND ${enabled()} AND ${noGalleryItemSql}
								AND (save_due IS NOT NULL OR (NOT ${captured} AND NOT EXISTS (SELECT 1 FROM gallery_image g
									WHERE g.job_id=image_job.id AND g.set_attempt IS NOT NULL)))`);
						await tx.run(
							sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL
								WHERE save_attempt IS NOT NULL AND NOT ${pairMarkerPresent}`,
						);
					},
					{ behavior: "immediate" },
				),
			);
		},
		/**
		 * A worker pass clears every claim except those of attempts still running in this process:
		 * a claim whose release failed. It never counts a try.
		 */
		clearAbandoned(running: readonly string[]) {
			const keep = running.length
				? sql` AND save_attempt NOT IN (${sql.join(
						running.map((token) => sql`${token}`),
						sql`,`,
					)})`
				: sql``;
			return use((db) =>
				db.run(
					sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL
						WHERE save_attempt IS NOT NULL AND NOT ${pairMarkerPresent}${keep}`,
				),
			);
		},
		/** A local preview retry rechecks the verified primary and never arms a provider read. */
		retryPreview(
			id: string,
			now: number,
			retireUnavailableFile: (row: UnavailableFile) => Promise<boolean>,
			revision?: string,
		) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						if (!(await tx.get(sql`SELECT 1 FROM image_job WHERE id=${id} AND ${enabled()}`)))
							return false;
						if (isProductionOriginal(id) && !(await currentOriginal(tx, id))) return false;
						if (revision === undefined) return queueSinglePreview(tx, id, now, "retry");
						const missing = await tx.get<UnavailableFile>(sql`SELECT job_id,mime,saved_at,digest
							FROM gallery_image WHERE job_id=${id} AND (${previewRevisionSql})=${revision}`);
						if (!missing || !(await retireUnavailableFile(missing))) return false;
						await tx.run(sql`DELETE FROM gallery_image WHERE job_id=${id}`);
						if (!(await queueSinglePreview(tx, id, now, { revision }))) tx.rollback();
						return true;
					},
					{ behavior: "immediate" },
				),
			).catch((error: unknown) => {
				if (error instanceof TransactionRollbackError) return false;
				throw error;
			});
		},
		/**
		 * Retry download or Download again: arm a failed, removed or missing result whose
		 * link is unexpired, whose key is current and whose reads are not paused. The caller must
		 * durably retire an unavailable single file before the intent can take ownership.
		 */
		retry(
			target: string | ImageJob,
			clock: number | (() => number),
			retireUnavailableFile: (row: UnavailableFile) => Promise<boolean>,
			verified?: { revision: string; digest: string },
		) {
			const { id, current } = saveTarget(target);
			return use((db) =>
				db.transaction(
					async (tx) => {
						if (isProductionOriginal(id)) {
							if (!(await currentOriginal(tx, target))) return false;
						} else {
							const job = await tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE ${current}`);
							if (
								!job ||
								linksClosed(job) ||
								(await unverifiedVideoInput(tx, job)) ||
								(isExtensionClaim(job) &&
									!(await permitsExtension(tx, job, "retry", extensionEnabled(installation))))
							)
								return false;
						}
						// A stale Download again action must not clear an unfinished Remove.
						if ((await pendingOriginalRemovals(tx, [id])).length) return false;
						const now = typeof clock === "function" ? clock() : clock;
						const eligible = sql`image_job.id=${id} AND ${enabled()} AND ${retryableSql(now)} AND ${currentCredential}
							AND save_attempt IS NULL AND NOT ${finalSetOutcomeSql}
							AND json_type(save_outcome,'$.captureSet') IS NULL
							AND json_type(save_outcome,'$.preview') IS NULL`;
						const missing = await tx.get<
							UnavailableFile & {
								set_attempt: string | null;
								positioned_attempt: string | null;
							}
						>(sql`SELECT g.job_id, g.mime, g.saved_at, g.digest, g.set_attempt, p.attempt AS positioned_attempt
							FROM image_job JOIN gallery_image g ON g.job_id=image_job.id
							LEFT JOIN gallery_positioned p ON p.job_id=g.job_id WHERE ${eligible}
							AND save_hold IS NULL AND (save_due IS NULL OR (g.set_attempt IS NULL AND p.attempt IS NULL))
							AND g.state='unavailable'`);
						if (missing?.set_attempt === null && missing.positioned_attempt === null) {
							// The unavailable row owns the old file until its removal is durable.
							// A refused removal rolls no ownership into the staging queue.
							if (!(await retireUnavailableFile(missing))) return false;
							await tx.run(sql`DELETE FROM gallery_image WHERE job_id=${id}`);
							// Restore the lost link from the same verified original before
							// a provider failure could leave it without a Gallery entry.
							if (
								verified?.digest === missing.digest &&
								(await queueSinglePreview(tx, id, now, verified))
							)
								return true;
						}
						const armed =
							await tx.get<ImageJob>(sql`UPDATE image_job SET save_hold=NULL, save_tries=0, save_outcome=NULL,
							save_due=MAX(${now},COALESCE(next_read_at,0)), phase_changed_at=${now}
							WHERE ${eligible} AND ${noGalleryItemSql}
								AND (save_hold IN ('failed','removed') OR ${!!missing})
							RETURNING *`);
						if (armed && (isProductionOriginal(id) || !isVideoJob(armed))) {
							await cancelMissingRetry(tx, id);
							await enqueueImageSave(tx, id);
						}
						return !!armed;
					},
					{ behavior: "immediate" },
				),
			);
		},
	};
}
