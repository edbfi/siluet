import { sql } from "drizzle-orm";
import { ordinaryGallery } from "./gallery-ownership";
import type { Installation, InstallationTransaction, StudioDatabase } from "./installation";

/** Shared staging ceiling for images, sets and private captures, including video. */
export const imageStagingLimit = 6_340 * 1024 * 1024;

// position orders the whole queue. Ordinary singles and sets share media_position 0.
export const galleryStagingSchema = `CREATE TABLE gallery_staging (
	position INTEGER PRIMARY KEY,
	job_id TEXT NOT NULL REFERENCES image_job(id),
	media_position INTEGER NOT NULL DEFAULT 0 CHECK(typeof(media_position)='integer' AND media_position IN (0,1,2)),
	attempt TEXT UNIQUE,
	bytes INTEGER NOT NULL DEFAULT 0 CHECK(typeof(bytes)='integer' AND bytes BETWEEN 0 AND ${imageStagingLimit}),
	CHECK (attempt IS NULL OR bytes>0),
	UNIQUE (job_id,media_position)
)`;

export const galleryMissingRetrySchema = `CREATE TABLE gallery_missing_retry (
	job_id TEXT PRIMARY KEY NOT NULL,
	media_position INTEGER NOT NULL DEFAULT 0 CHECK(typeof(media_position)='integer' AND media_position=0),
	revision TEXT NOT NULL,
	due INTEGER NOT NULL CHECK(typeof(due)='integer'),
	FOREIGN KEY (job_id,media_position) REFERENCES gallery_staging(job_id,media_position)
)`;

export function cancelMissingRetry(
	tx: Pick<InstallationTransaction, "run">,
	id: string,
	revision?: string,
) {
	return tx.run(sql`DELETE FROM gallery_missing_retry WHERE job_id=${id}
		AND ${ordinaryGallery(sql`${id}`)}
		${revision === undefined ? sql.empty() : sql`AND revision=${revision}`}`);
}

export type StagingCharge = {
	position: number;
	job_id: string;
	attempt: string | null;
	bytes: number;
};

/** Assign the original queue position in the transaction that first arms Save. */
export function enqueueImageSave(tx: Pick<InstallationTransaction, "run">, id: string) {
	return tx.run(sql`INSERT INTO gallery_staging(job_id) SELECT ${id} WHERE ${ordinaryGallery(sql`${id}`)}
		ON CONFLICT(job_id,media_position) DO NOTHING`);
}

/**
 * Check against the same snapshot used to set the job's Save fence. A retained charge already
 * counts towards this attempt. A full charge with unfinished cleanup cannot be reused.
 */
export async function roomForStagedSave(
	tx: InstallationTransaction,
	id: string,
	bytes: number,
	limit: number,
	position: 0 | 1 | 2 = 0,
) {
	return Boolean(
		await tx.get(sql`SELECT 1 FROM gallery_staging
			WHERE job_id=${id} AND media_position=${position} AND attempt IS NULL AND bytes<=${bytes}
			AND (SELECT SUM(bytes) FROM gallery_staging)+(${bytes}-gallery_staging.bytes)<=${limit}`),
	);
}

export function chargeStagedSave(
	tx: InstallationTransaction,
	id: string,
	attempt: string,
	bytes: number,
	position: 0 | 1 | 2 = 0,
) {
	return tx.get(
		sql`UPDATE gallery_staging SET attempt=${attempt}, bytes=${bytes} WHERE job_id=${id} AND media_position=${position} AND attempt IS NULL RETURNING position`,
	);
}

// Only a primary belongs to the owner. Its replacement still occupies staging
// until promotion or rejection, including the unlink and directory sync.
const settledOwner = sql`${ordinaryGallery(sql`s.job_id`)} AND NOT EXISTS (
	SELECT 1 FROM gallery_original o WHERE o.job_id=s.job_id AND o.candidate=1)`;

/** A reconciliation may only touch a charge that still belongs to the settled attempt. */
export function canReconcileStaging(tx: InstallationTransaction, charge: StagingCharge) {
	return tx.get(sql`SELECT 1 FROM gallery_staging s JOIN image_job j ON j.id=s.job_id
		WHERE s.media_position=0 AND s.position=${charge.position} AND s.job_id=${charge.job_id}
		AND s.attempt IS ${charge.attempt} AND s.bytes=${charge.bytes} AND j.save_attempt IS NULL
		AND ${settledOwner} AND NOT EXISTS (SELECT 1 FROM gallery_original_removal r WHERE r.job_id=s.job_id)`);
}

/** Lower the charge in the same transaction that reconciles the files. */
export function reconcileStagingCharge(tx: InstallationTransaction, id: string, retained: number) {
	return tx.run(
		sql`UPDATE gallery_staging SET attempt=NULL, bytes=${retained} WHERE job_id=${id} AND media_position=0
			AND ${ordinaryGallery(sql`${id}`)}`,
	);
}

/** Retained files and already captured originals, including candidates recovered
 * before the worker's first scan, do not need another write allowance.
 * At recovery a set or layer attempt may also own a later partial. */
export async function stagingWriters(
	db: StudioDatabase,
	purpose: "export" | "recovery" = "export",
	token?: string,
) {
	const rows = await db.all<{
		job_id: string;
		media_position: number;
		attempt: string;
		bytes: number;
	}>(sql`SELECT s.job_id,s.media_position,s.attempt,s.bytes
		FROM gallery_staging s WHERE ${token === undefined ? sql`s.attempt IS NOT NULL` : sql`s.attempt=${token}`}
		AND (${purpose} = 'recovery' OR s.media_position<>0 OR NOT EXISTS (
			SELECT 1 FROM gallery_original o WHERE o.job_id=s.job_id AND o.writing_attempt=s.attempt))`);
	const writers = [];
	for (const { job_id, media_position, attempt, bytes } of rows) {
		if (media_position) {
			const { firstPairWork, seedanceCompletionWork } = await import("./pair-completion");
			// Every export shares the disk. Only discount Seedance files already on disk
			// for space planning, never for recovery or a worker checking its own token.
			const planningExport = purpose === "export" && token === undefined;
			const work =
				(await firstPairWork(db, job_id, Number.MAX_SAFE_INTEGER, "settle")) ??
				(planningExport
					? await seedanceCompletionWork(db, job_id, Number.MAX_SAFE_INTEGER, "settle")
					: undefined);
			if (
				work?.members.some(
					(m) =>
						m.position === media_position &&
						(m.retirement?.token === attempt || m.candidate?.writing_attempt === attempt),
				)
			)
				continue;
			if (!work) {
				const { pendingRemoval, pendingSeedanceRemoval } = await import("./pair-removal-receipt");
				const intent =
					(await pendingRemoval(db, job_id)) ??
					(planningExport ? await pendingSeedanceRemoval(db, job_id) : undefined);
				if (
					intent?.charges.some(
						(c) => c.position === media_position && c.token === attempt && c.kind !== "transfer",
					)
				)
					continue;
			}
		}
		writers.push({ attempt, bytes });
	}
	return writers;
}

export function galleryStagingStore({ use }: Installation) {
	const ordinary = sql`SELECT s.position,s.job_id,s.attempt,s.bytes
		FROM gallery_staging s WHERE s.media_position=0`;
	const byPosition = sql`${ordinary} ORDER BY s.position`;
	return {
		enqueue: (id: string) => use((db) => enqueueImageSave(db, id)),
		async queued(ids: readonly string[]) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const charges = await tx.all<StagingCharge>(byPosition);
						const recorded = new Set(charges.map(({ job_id }) => job_id));
						const missing = ids.filter((id) => !recorded.has(id));
						if (!missing.length) return charges;
						for (const id of missing) await enqueueImageSave(tx, id);
						return tx.all<StagingCharge>(byPosition);
					},
					{ behavior: "immediate" },
				),
			);
		},
		charges: () => use((db) => db.all<StagingCharge>(byPosition)),
		charged: () =>
			use((db) => db.all<StagingCharge>(sql`${ordinary} AND s.bytes>0 ORDER BY s.position`)),
		// Classification wakes the worker. Waiting for it is not a cleanup failure.
		reconcilable: () =>
			use((db) =>
				db.all<StagingCharge>(
					sql`${ordinary} AND s.bytes>0 AND ${settledOwner} ORDER BY s.position`,
				),
			),
		prune() {
			return use((db) =>
				db.run(sql`DELETE FROM gallery_staging AS s WHERE bytes=0 AND media_position=0 AND ${ordinaryGallery(sql`s.job_id`)}
					AND NOT EXISTS (SELECT 1 FROM gallery_missing_retry WHERE job_id=s.job_id)
					AND NOT EXISTS (
						SELECT 1 FROM image_job WHERE id=s.job_id
						AND state='completed' AND save_due IS NOT NULL AND save_hold IS NULL
					)`),
			);
		},
	};
}
