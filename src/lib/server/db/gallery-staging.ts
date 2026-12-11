import { sql } from "drizzle-orm";
import type { Installation, InstallationTransaction } from "./installation";

/** Shared staging ceiling for single images, ordinary sets and 8K sets (M7). */
export const imageStagingLimit = 6_340 * 1024 * 1024;

export const galleryStagingSchema = `CREATE TABLE gallery_staging (
	position INTEGER PRIMARY KEY,
	job_id TEXT NOT NULL UNIQUE REFERENCES image_job(id),
	attempt TEXT UNIQUE,
	bytes INTEGER NOT NULL DEFAULT 0 CHECK(typeof(bytes)='integer' AND bytes BETWEEN 0 AND ${imageStagingLimit}),
	CHECK (attempt IS NULL OR bytes>0)
)`;

export const galleryMissingRetrySchema = `CREATE TABLE gallery_missing_retry (
	job_id TEXT PRIMARY KEY NOT NULL REFERENCES gallery_staging(job_id),
	revision TEXT NOT NULL,
	due INTEGER NOT NULL CHECK(typeof(due)='integer')
)`;

export function cancelMissingRetry(tx: InstallationTransaction, id: string) {
	return tx.run(sql`DELETE FROM gallery_missing_retry WHERE job_id=${id}`);
}

export type StagingCharge = {
	position: number;
	job_id: string;
	attempt: string | null;
	bytes: number;
};

/** Assign the original queue position in the transaction that first arms Save. */
export function enqueueImageSave(tx: Pick<InstallationTransaction, "run">, id: string) {
	return tx.run(sql`INSERT INTO gallery_staging(job_id) VALUES (${id})
		ON CONFLICT(job_id) DO NOTHING`);
}

/**
 * Check against the same snapshot used to set the job's Save fence. A retained charge already
 * counts towards this attempt. A full charge with unfinished cleanup cannot be reused.
 */
export async function roomForImageSave(
	tx: InstallationTransaction,
	id: string,
	bytes: number,
	limit: number,
) {
	return Boolean(
		await tx.get(sql`SELECT 1 FROM gallery_staging
			WHERE job_id=${id} AND attempt IS NULL AND bytes<=${bytes}
			AND (SELECT SUM(bytes) FROM gallery_staging)+(${bytes}-gallery_staging.bytes)<=${limit}`),
	);
}

export function chargeImageSave(
	tx: InstallationTransaction,
	id: string,
	attempt: string,
	bytes: number,
) {
	return tx.run(
		sql`UPDATE gallery_staging SET attempt=${attempt}, bytes=${bytes} WHERE job_id=${id}`,
	);
}

/** A reconciliation may only touch a charge that still belongs to the settled attempt. */
export function canReconcileStaging(tx: InstallationTransaction, charge: StagingCharge) {
	return tx.get(sql`SELECT 1 FROM gallery_staging s JOIN image_job j ON j.id=s.job_id
		WHERE s.position=${charge.position} AND s.job_id=${charge.job_id}
		AND s.attempt IS ${charge.attempt} AND s.bytes=${charge.bytes} AND j.save_attempt IS NULL`);
}

/** Lower the charge in the same transaction that reconciles the files. */
export function reconcileStagingCharge(tx: InstallationTransaction, id: string, retained: number) {
	return tx.run(sql`UPDATE gallery_staging SET attempt=NULL, bytes=${retained} WHERE job_id=${id}`);
}

export function galleryStagingStore({ use }: Installation) {
	const byPosition = sql`SELECT * FROM gallery_staging ORDER BY position`;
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
			use((db) =>
				db.all<StagingCharge>(sql`SELECT * FROM gallery_staging WHERE bytes>0 ORDER BY position`),
			),
		prune() {
			return use((db) =>
				db.run(sql`DELETE FROM gallery_staging WHERE bytes=0
					AND NOT EXISTS (SELECT 1 FROM gallery_missing_retry WHERE job_id=gallery_staging.job_id)
					AND NOT EXISTS (
						SELECT 1 FROM image_job WHERE id=gallery_staging.job_id
						AND state='completed' AND save_due IS NOT NULL AND save_hold IS NULL
					)`),
			);
		},
	};
}
