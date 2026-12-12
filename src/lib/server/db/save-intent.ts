import { type SQL, sql } from "drizzle-orm";
import { poyoResultWindowMs } from "../services/jobs/result-window";
import {
	cancelMissingRetry,
	chargeImageSave,
	enqueueImageSave,
	roomForImageSave,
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
import type { Installation } from "./installation";

/** Failed downloads before a job shows Download failed. */
export const saveTryLimit = 3;
/** Delays before the second and third try of a failed download. */
export const saveBackoff: readonly [number, number] = [30_000, 120_000];

/** An outcome the claimed attempt recorded, or `fenced` when Remove or restart took it back. */
export type SaveOutcome = "done" | "fenced";

const waiting = sql`image_job.state='completed' AND image_job.save_due IS NOT NULL
	AND image_job.save_hold IS NULL AND image_job.save_attempt IS NULL AND ${noGalleryItemSql}`;
const claimable = (now: number) => sql`${waiting} AND image_job.save_due<=${now}`;
const expiredImage = (now: number) =>
	sql`NOT ${videoJobSql} AND expires_at IS NOT NULL AND expires_at<=${now}`;

const automaticImage = (now: number) =>
	sql`NOT ${videoJobSql} AND ${claimable(now)} AND NOT (${expiredImage(now)})
		AND ${unpausedSql} AND ${currentCredential}`;

// Keep in step with linksExpireAt (covered by Retry missing positions tests).
const linksEnd = sql`COALESCE(image_job.expires_at, CASE WHEN image_job.provider='poyo'
	THEN COALESCE(image_job.submission_recorded_at,image_job.created_at)+${poyoResultWindowMs} END)`;
const liveLinks = (now: number) => sql`(${linksEnd} IS NULL OR ${linksEnd}>${now})`;

/** The unavailable position must still belong to the exact saved revision the owner asked for. */
const missingTarget = (revision?: string | SQL) =>
	sql`image_job.state='completed' AND image_job.save_attempt IS NULL
		AND image_job.save_hold IS NULL AND image_job.save_due IS NULL
		AND EXISTS (SELECT 1 FROM gallery_image g JOIN gallery_member m
			ON m.job_id=g.job_id AND m.set_attempt=g.set_attempt
			WHERE g.job_id=image_job.id AND g.state='saved' AND m.state='unavailable'
			${revision === undefined ? sql.empty() : sql`AND g.set_attempt=${revision}`})`;

const missingClaimable = (now: number, revision?: string | SQL) =>
	sql`${missingTarget(revision)} AND ${liveLinks(now)} AND ${unpausedSql} AND ${currentCredential}`;

const queuedMissing = (now: number, revision?: string) =>
	sql`EXISTS (SELECT 1 FROM gallery_missing_retry r WHERE r.job_id=image_job.id AND r.due<=${now}
		AND ${missingClaimable(now, sql`r.revision`)}
		${revision === undefined ? sql.empty() : sql`AND r.revision=${revision}`})`;

type MissingRequest = ImageJob & {
	retry_revision: string;
	retry_due: number;
	retry_expires: number | null;
};

/** The durable intent, hold and attempt fence behind automatic Save (D9). */
export function saveIntentStore({ use }: Installation) {
	/**
	 * Every outcome applies only to the attempt that still holds the job, under its current key
	 * and with no hold, as publication does. A replaced key gets the claim back unchanged.
	 */
	async function settle(id: string, token: string, changes: ReturnType<typeof sql>) {
		const row = await use(async (db) => {
			const done =
				await db.get(sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL, ${changes}
				WHERE id=${id} AND save_attempt=${token} AND save_hold IS NULL AND ${currentCredential}
				RETURNING id`);
			if (!done)
				await db.run(
					sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL
						WHERE id=${id} AND save_attempt=${token}`,
				);
			return done;
		});
		return (row ? "done" : "fenced") satisfies SaveOutcome;
	}
	return {
		/** Due, unclaimed intents and expired image waiters, oldest first. */
		pendingSaves(now: number) {
			return use((db) =>
				db.all<ImageJob>(
					sql`SELECT * FROM image_job WHERE ${waiting}
						AND (save_due<=${now} OR (${expiredImage(now)})) ORDER BY save_due, created_at, id`,
				),
			);
		},
		/** The earliest later time an unclaimed intent becomes due or an image link expires. */
		async nextDue(now: number) {
			const row = await use((db) =>
				db.get<{ due: number | null }>(sql`SELECT MIN(due) AS due FROM (
					SELECT save_due AS due FROM image_job WHERE ${waiting} AND save_due>${now}
					UNION ALL
					SELECT expires_at AS due FROM image_job WHERE ${waiting}
						AND NOT ${videoJobSql} AND expires_at>${now}
				)`),
			);
			return row?.due ?? null;
		},
		claim(id: string, token: string, now: number) {
			return use((db) =>
				db.get<ImageJob>(sql`UPDATE image_job SET save_attempt=${token}, save_claimed_at=${now}
					WHERE id=${id} AND ${claimable(now)} RETURNING *`),
			);
		},
		/** A staging reservation and its Save fence become durable together, before any transfer. */
		claimImage(
			id: string,
			token: string,
			{
				bytes,
				limit,
				clock,
				canSchedule,
				revision,
				refresh,
			}: {
				bytes: number;
				limit: number;
				clock: () => number;
				canSchedule: (job: ImageJob) => boolean;
				revision?: string;
				refresh?: () => boolean;
			},
		) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const room = await roomForImageSave(tx, id, bytes, limit);
						const now = clock();
						const eligible =
							revision === undefined ? automaticImage(now) : queuedMissing(now, revision);
						const job = await tx.get<ImageJob>(
							sql`SELECT * FROM image_job WHERE id=${id} AND ${eligible}`,
						);
						if (!job || !canSchedule(job)) return;
						// Refresh and cooldown can make an older job eligible after the worker's scan.
						// No other status write can intervene between this check and the reservation.
						const earlier = await tx.all<ImageJob>(sql`SELECT image_job.* FROM gallery_staging s
							JOIN image_job ON image_job.id=s.job_id
							WHERE s.position<(SELECT position FROM gallery_staging WHERE job_id=${id})
								AND s.attempt IS NULL AND (${automaticImage(now)} OR ${queuedMissing(now)})`);
						if (refresh?.() || earlier.some(canSchedule)) return "refresh" as const;
						if (!room) return "capacity" as const;
						const claimed = await tx.get<ImageJob>(sql`UPDATE image_job
							SET save_attempt=${token}, save_claimed_at=${now} WHERE id=${id} RETURNING *`);
						await chargeImageSave(tx, id, token, bytes);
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
					WHERE id=${id} AND state='completed' AND save_due IS NOT NULL AND save_hold IS NULL
					AND save_attempt IS NULL AND expires_at IS NOT NULL AND expires_at<=${now}
					AND ${noGalleryItemSql} RETURNING *`),
			);
		},
		/** Try again at `until` with `tries` failures counted. */
		defer(id: string, token: string, until: number, tries: number) {
			return settle(id, token, sql`save_due=MAX(save_due,${until}), save_tries=${tries}`);
		},
		/**
		 * Save ends without a file at `now`. `outcome` records a set that saved no member: its
		 * counts and each position.
		 */
		hold(
			id: string,
			token: string,
			reason: SaveHold,
			now: number,
			tries?: number,
			outcome?: string,
		) {
			return settle(
				id,
				token,
				sql`save_due=NULL, save_hold=${reason}, save_tries=COALESCE(${tries ?? null},save_tries),
					save_outcome=${outcome ?? null}, phase_changed_at=${now}`,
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
		queueMissing(id: string, revision: string, clock: () => number) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const now = clock();
						if (
							!(await tx.get(sql`SELECT 1 FROM image_job
							WHERE id=${id} AND ${missingClaimable(now, revision)}`))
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
							WHERE id=${id} AND save_attempt=${token} RETURNING id`))
						)
							return;
						await tx.run(sql`INSERT INTO gallery_missing_retry(job_id,revision,due)
							SELECT id,${revision},${due} FROM image_job WHERE id=${id} AND ${missingClaimable(now, revision)}`);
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
						await tx.run(sql`DELETE FROM gallery_missing_retry AS r WHERE NOT EXISTS (
							SELECT 1 FROM image_job WHERE id=r.job_id AND ${missingTarget(sql`r.revision`)}
							AND ${liveLinks(now)} AND ${currentCredential} AND (r.due>${now} OR ${unpausedSql})
						)`);
						return tx.all<MissingRequest>(sql`SELECT image_job.*, r.revision AS retry_revision,
							r.due AS retry_due, ${linksEnd} AS retry_expires
							FROM gallery_missing_retry r JOIN image_job ON image_job.id=r.job_id`);
					},
					{ behavior: "immediate" },
				),
			);
		},
		missingRetryIds: () =>
			use((db) => db.all<{ job_id: string }>(sql`SELECT job_id FROM gallery_missing_retry`)),
		cancelMissing: (id: string, revision: string) =>
			use((db) =>
				db.run(sql`DELETE FROM gallery_missing_retry WHERE job_id=${id} AND revision=${revision}`),
			),
		/**
		 * The provider's link has expired: nothing is left to download. Expiry is a row timestamp
		 * that needs no key, so a replaced or removed key cannot keep the intent pending.
		 */
		async expire(id: string, token: string, now: number) {
			const row = await use(async (db) => {
				const done = await db.get(sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL,
					save_due=NULL, phase_changed_at=${now} WHERE id=${id} AND save_attempt=${token} AND save_hold IS NULL
					AND expires_at IS NOT NULL AND expires_at<=${now} RETURNING id`);
				if (!done)
					await db.run(
						sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL
							WHERE id=${id} AND save_attempt=${token}`,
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
		 * A crash during an automatic Save counts one try (D9). A claim left under a Save hold or a
		 * status-size pause only loses its fence. Automatic Save has a due time, so a due-less claim
		 * with a set manifest is Retry missing positions, even if a Gallery read marked the set
		 * unavailable. That manual retry only loses its fence too.
		 */
		recoverCrashed(now: number, backoff: readonly [number, number] = saveBackoff) {
			const tries = sql`MIN(save_tries+1,${saveTryLimit})`;
			return use((db) =>
				db.transaction(
					async (tx) => {
						// A set outcome a previous try recorded no longer describes this job.
						await tx.run(sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL, save_tries=${tries}, save_outcome=NULL,
							save_hold=CASE WHEN ${tries}>=${saveTryLimit} THEN 'failed' ELSE NULL END,
							phase_changed_at=CASE WHEN ${tries}>=${saveTryLimit} THEN ${now} ELSE phase_changed_at END,
							save_due=CASE WHEN ${tries}>=${saveTryLimit} THEN NULL
								ELSE MAX(COALESCE(save_due,0),
									${now}+CASE ${tries} WHEN 1 THEN ${backoff[0]} ELSE ${backoff[1]} END) END
							WHERE save_attempt IS NOT NULL AND save_hold IS NULL AND pause_reason IS NOT 'status-size'
								AND ${noGalleryItemSql}
								AND NOT (save_due IS NULL AND EXISTS (SELECT 1 FROM gallery_image g
									WHERE g.job_id=image_job.id AND g.set_attempt IS NOT NULL))`);
						await tx.run(
							sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL
								WHERE save_attempt IS NOT NULL`,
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
						WHERE save_attempt IS NOT NULL${keep}`,
				),
			);
		},
		/**
		 * Retry download or Download again: arm a failed, removed or missing result whose
		 * link is unexpired, whose key is current and whose reads are not paused. The caller must
		 * durably retire an unavailable single file before the intent can take ownership.
		 */
		retry(id: string, now: number, retireUnavailableFile: (id: string) => Promise<boolean>) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const eligible = sql`image_job.id=${id} AND ${retryableSql(now)} AND ${currentCredential}
							AND save_attempt IS NULL AND NOT ${finalSetOutcomeSql}`;
						const missing = await tx.get<{
							set_attempt: string | null;
							positioned_attempt: string | null;
						}>(sql`SELECT g.set_attempt, p.attempt AS positioned_attempt
							FROM image_job JOIN gallery_image g ON g.job_id=image_job.id
							LEFT JOIN gallery_positioned p ON p.job_id=g.job_id WHERE ${eligible}
							AND save_hold IS NULL AND (save_due IS NULL OR (g.set_attempt IS NULL AND p.attempt IS NULL))
							AND g.state='unavailable'`);
						if (missing?.set_attempt === null && missing.positioned_attempt === null) {
							// The unavailable row owns the old file until its removal is durable.
							// A refused removal rolls no ownership into the staging queue.
							if (!(await retireUnavailableFile(id))) return false;
							await tx.run(sql`DELETE FROM gallery_image WHERE job_id=${id}`);
						}
						const armed =
							await tx.get<ImageJob>(sql`UPDATE image_job SET save_hold=NULL, save_tries=0, save_outcome=NULL,
							save_due=MAX(${now},COALESCE(next_read_at,0)), phase_changed_at=${now}
							WHERE ${eligible} AND ${noGalleryItemSql}
								AND (save_hold IN ('failed','removed') OR ${!!missing})
							RETURNING *`);
						if (armed && !isVideoJob(armed)) {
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
