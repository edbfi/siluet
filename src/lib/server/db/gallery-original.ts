import { sql } from "drizzle-orm";
import { klingSetKey } from "../../shared/gallery/kling-image-set";
import { layerOperation } from "../../shared/gallery/positioned-layers";
import { currentCredential, type ImageJob, videoJobSql } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";

/** Capture is independent of preview publication, including incomplete layer sets. */
export const galleryOriginalSchema = `CREATE TABLE gallery_original (
	job_id TEXT NOT NULL REFERENCES image_job (id),
	position INTEGER NOT NULL CHECK (typeof(position)='integer' AND position BETWEEN 1 AND 100),
	revision TEXT PRIMARY KEY NOT NULL CHECK (length(revision)=32 AND revision NOT GLOB '*[^0-9a-f]*'),
	writing_attempt TEXT NOT NULL CHECK (length(writing_attempt)=36 AND writing_attempt NOT GLOB '*[^0-9a-f-]*'),
	kind TEXT NOT NULL CHECK (kind='image' OR (kind='video' AND position=1)),
	size INTEGER NOT NULL CHECK (typeof(size)='integer' AND size BETWEEN 1 AND 9007199254740991),
	file_identity TEXT NOT NULL CHECK (length(file_identity) BETWEEN 5 AND 128 AND file_identity NOT GLOB '*[^0-9/]*'),
	digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
	classification TEXT NOT NULL CHECK (classification IN ('pending','verified','unsupported','damaged')),
	reason TEXT,
	available INTEGER NOT NULL CHECK (available IN (0,1)),
	candidate INTEGER NOT NULL CHECK (candidate=0 OR (candidate=1 AND classification='pending')),
	reported_width INTEGER CHECK (reported_width IS NULL OR (typeof(reported_width)='integer' AND reported_width BETWEEN 1 AND 16384)),
	reported_height INTEGER CHECK (reported_height IS NULL OR (typeof(reported_height)='integer' AND reported_height BETWEEN 1 AND 16384)),
	report_mismatch INTEGER NOT NULL DEFAULT 0 CHECK (report_mismatch IN (0,1)),
	CHECK ((kind='image' AND classification='pending' AND available=1)
		OR (reported_width IS NULL AND reported_height IS NULL AND report_mismatch=0)),
	CHECK (CASE classification
		WHEN 'unsupported' THEN reason IS NOT NULL AND reason IN ('format','codec','duration','dimensions','size','profile')
		WHEN 'damaged' THEN reason IS NOT NULL AND reason IN ('container','decode')
		ELSE reason IS NULL END),
	UNIQUE (job_id,position,candidate)
)`;

/** Only facts needed to check an interrupted layer after a restart. */
export type LayerReport = {
	reported_width: number | null;
	reported_height: number | null;
	report_mismatch: 0 | 1;
};

type ReviewedJob = ImageJob & { binding?: string };

/** Check the same sealed image claim after a status read, transfer or decode. */
export function currentDelivery(
	db: Pick<InstallationTransaction, "get">,
	job: ReviewedJob,
	attempt?: string,
) {
	return db.get(sql`SELECT 1 FROM image_job WHERE id=${job.id} AND revision=${job.revision}
		AND state='completed' AND task_id IS ${job.task_id} AND save_hold IS NULL
		AND provider=${job.provider} AND model=${job.model} AND operation IS ${job.operation}
		AND binding=${job.binding ?? null} AND contract IS ${job.contract}
		AND video_terms IS ${job.video_terms} AND business_id IS ${job.business_id}
		AND batch_id IS ${job.batch_id} AND file_phase IS ${job.file_phase}
		AND save_attempt IS ${attempt ?? null}
		AND ${attempt ? currentCredential : sql`save_due IS NULL`}`);
}

export type OriginalClaim = {
	jobId: string;
	position: number;
	attempt: string;
	kind: "image" | "video";
	previousRevision?: string;
	report?: LayerReport;
	/** A single capture completes the transfer phase atomically. */
	single?: boolean;
	reviewed?: ReviewedJob;
};
export type Classification =
	| { classification: "verified" }
	| {
			classification: "unsupported";
			reason: "format" | "codec" | "duration" | "dimensions" | "size" | "profile";
	  }
	| { classification: "damaged"; reason: "container" | "decode" };
type Identity = { file_identity: string; size: number; digest: string; revision: string };
type Row = Identity &
	LayerReport & {
		job_id: string;
		position: number;
		writing_attempt: string;
		kind: OriginalClaim["kind"];
		classification: "pending" | Classification["classification"];
		reason: string | null;
		candidate: number;
		available: number;
	};
export function originalName(revision: string) {
	if (!/^[a-f0-9]{32}$/.test(revision)) throw new Error("Invalid original revision.");
	return `original-${revision}`;
}

// A removed revision must disappear from Jobs immediately, even when unlink
// needs another try. Keep its file name until the directory sync commits.
export const galleryOriginalRemovalSchema = `CREATE TABLE gallery_original_removal (
	job_id TEXT NOT NULL REFERENCES image_job (id),
	revision TEXT PRIMARY KEY NOT NULL CHECK (length(revision)=32 AND revision NOT GLOB '*[^0-9a-f]*')
)`;

/** Retired replacements alone never authorize removing the job's current files. */
export async function pendingOriginalRemovals(
	db: Pick<InstallationTransaction, "all">,
	ids: readonly string[],
) {
	if (!ids.length) return [];
	const rows = await db.all<{ id: string }>(sql`SELECT DISTINCT j.id FROM gallery_original_removal r
		JOIN image_job j ON j.id=r.job_id WHERE j.save_hold='removed' AND j.id IN (${sql.join(
			ids.map((id) => sql`${id}`),
			sql`,`,
		)})`);
	return rows.map((row) => row.id);
}

export async function canRemoveOriginals(
	tx: InstallationTransaction,
	id: string,
	confirmation: "remove" | "retry",
) {
	if (
		confirmation === "remove" &&
		(await tx.get(sql`SELECT 1 FROM gallery_original WHERE job_id=${id} AND candidate=0`))
	)
		return true;
	return (await pendingOriginalRemovals(tx, [id])).length > 0;
}

export async function removeOriginals(tx: InstallationTransaction, id: string, revision?: string) {
	const target =
		revision === undefined ? sql`job_id=${id}` : sql`job_id=${id} AND revision=${revision}`;
	await tx.run(sql`INSERT INTO gallery_original_removal(job_id,revision)
		SELECT job_id,revision FROM gallery_original WHERE ${target}`);
	await tx.run(sql`DELETE FROM gallery_original WHERE ${target}`);
}

/** The caller must retire the files before this transaction commits. */
export function retiringOriginals(tx: InstallationTransaction, id?: string) {
	return tx.all<{ job_id: string; revision: string }>(
		id === undefined
			? sql`DELETE FROM gallery_original_removal RETURNING job_id,revision`
			: sql`DELETE FROM gallery_original_removal WHERE job_id=${id} RETURNING job_id,revision`,
	);
}

const singleWithoutPreview = sql`operation IS NOT ${layerOperation} AND operation IS NOT ${klingSetKey.operation}
	AND CASE WHEN json_valid(contract) THEN json_type(contract,'$.save') IS NULL ELSE contract IS NULL END
	AND NOT EXISTS (SELECT 1 FROM gallery_image WHERE job_id=image_job.id)`;

/** Recheck the surviving original locally, after a quota hold or loss of its Gallery link. */
export async function queueSinglePreview(
	tx: InstallationTransaction,
	id: string,
	now: number,
	source: "retry" | { revision: string },
) {
	const eligible =
		source === "retry"
			? sql`save_hold='failed' AND json_extract(save_outcome,'$.reason')='disk' AND json_type(save_outcome,'$.preview')='true'`
			: sql`save_hold IS NULL`;
	const queued = await tx.get(sql`UPDATE image_job
		SET save_hold=NULL,save_outcome='{"preview":true}',phase_changed_at=${now}
		WHERE id=${id} AND state='completed' AND ${eligible}
		AND save_due IS NULL AND save_attempt IS NULL AND ${singleWithoutPreview}
		AND EXISTS (SELECT 1 FROM gallery_original WHERE job_id=image_job.id
			AND candidate=0 AND position=1 AND available=1 AND classification='verified'
			${source === "retry" ? sql.empty() : sql`AND revision=${source.revision}`}) RETURNING id`);
	if (!queued) return false;
	await tx.run(
		sql`UPDATE gallery_original SET classification='pending' WHERE job_id=${id} AND candidate=0 AND position=1`,
	);
	return true;
}

// Single capture releases its transfer claim before verification. If the last
// usable copy is lost, leave a manual retry. A pending replacement still owns
// verification and must not be blocked by a hold.
async function lostSingle(tx: InstallationTransaction, row: Row) {
	if (row.position !== 1) return;
	await tx.run(sql`UPDATE image_job SET save_hold='failed', phase_changed_at=${Date.now()},save_outcome=NULL
		WHERE id=${row.job_id} AND state='completed'
		AND save_attempt IS NULL AND save_due IS NULL
		AND (save_hold IS NULL OR (save_hold='failed' AND json_type(save_outcome,'$.preview')='true'))
		AND ${singleWithoutPreview}
		AND NOT EXISTS (SELECT 1 FROM gallery_original WHERE job_id=image_job.id
			AND (position<>1 OR (available=1 AND classification!='damaged')))`);
}

const clearReport = sql`reported_width=NULL, reported_height=NULL, report_mismatch=0`;

export function identifyCapture(
	db: Pick<InstallationTransaction, "run">,
	revision: string,
	signature: string,
) {
	return db.run(
		sql`UPDATE gallery_original SET file_identity=${signature} WHERE revision=${revision}`,
	);
}

async function missing(tx: InstallationTransaction, row: Row) {
	const changed = await tx.get(
		row.candidate
			? sql`DELETE FROM gallery_original WHERE revision=${row.revision} AND candidate=1 RETURNING revision`
			: sql`UPDATE gallery_original SET available=0, ${clearReport}
				WHERE revision=${row.revision} AND available=1 RETURNING revision`,
	);
	if (changed) await lostSingle(tx, row);
}

type OnClassification = (
	tx: InstallationTransaction,
	retained: Row["classification"],
) => Promise<void>;
export function originalRecords({ use }: Installation) {
	const write = <T>(fn: (tx: InstallationTransaction) => Promise<T>) =>
		use((db) => db.transaction(fn, { behavior: "immediate" }));
	const byRevision = (revision: string) =>
		sql`SELECT * FROM gallery_original WHERE revision=${revision}`;
	const primary = (id: string, position: number) =>
		sql`SELECT * FROM gallery_original WHERE job_id=${id} AND position=${position} AND candidate=0`;
	return {
		get: (id: string, position: number) => use((db) => db.get<Row>(primary(id, position))),
		find: (revision: string) => use((db) => db.get<Row>(byRevision(revision))),
		list: (id: string) =>
			use((db) =>
				db.all<Row>(
					sql`SELECT * FROM gallery_original WHERE job_id=${id} AND candidate=0 ORDER BY position`,
				),
			),
		written: (id: string, attempt: string) =>
			use((db) =>
				db.all<Row>(sql`SELECT * FROM gallery_original WHERE job_id=${id}
			AND writing_attempt=${attempt} AND classification='pending' AND available=1 ORDER BY position`),
			),
		pending: () =>
			use((db) =>
				db.all<Row>(
					sql`SELECT * FROM gallery_original WHERE classification='pending' AND available=1 ORDER BY job_id,position`,
				),
			),
		async publish(claim: OriginalClaim, file: Identity, unchanged: () => Promise<boolean>) {
			const { jobId, position, attempt, kind, previousRevision, report } = claim;
			return write(async (tx) => {
				const authority =
					await tx.get(sql`SELECT 1 FROM image_job WHERE id=${jobId} AND state='completed'
					AND save_attempt=${attempt} AND save_hold IS NULL AND ${currentCredential}
					AND (CASE WHEN ${videoJobSql} THEN 'video' ELSE 'image' END)=${kind}`);
				if (!authority || (claim.reviewed && !(await currentDelivery(tx, claim.reviewed, attempt))))
					return false;
				const current = await tx.get<Row>(primary(jobId, position));
				if (
					current?.revision !== previousRevision ||
					(current?.classification === "pending" && current.available)
				)
					return false;
				if (
					current &&
					(await tx.get(
						sql`SELECT 1 FROM gallery_original WHERE job_id=${jobId} AND position=${position} AND candidate=1`,
					))
				)
					return false;
				if (!(await unchanged())) throw new Error("The captured original changed.");
				await tx.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,
					classification,available,candidate,reported_width,reported_height,report_mismatch)
					VALUES(${jobId},${position},${file.revision},${attempt},${kind},${file.size},${file.file_identity},${file.digest},
						'pending',1,${current ? 1 : 0},${report?.reported_width ?? null},${report?.reported_height ?? null},${report?.report_mismatch ?? 0})`);
				if (claim.single)
					await tx.run(sql`UPDATE image_job SET save_attempt=NULL,save_claimed_at=NULL,save_due=NULL
					WHERE id=${jobId} AND save_attempt=${attempt}`);
				return true;
			});
		},
		/** A committed capture can fill a missing position offline. Only a verified
		 * retry with current authority may displace an available copy. */
		classify(
			revision: string,
			outcome: Classification,
			unchanged: () => Promise<boolean>,
			settle?: OnClassification,
			inspectedPrior?: string,
		) {
			return write(async (tx) => {
				const row = await tx.get<Row>(byRevision(revision));
				if (row?.classification !== "pending" || !row.available) return { updated: false };
				const valid = await unchanged();
				let retired: string | undefined;
				if (row.candidate) {
					const prior = await tx.get<Row>(primary(row.job_id, row.position));
					const job = await tx.get<{ authorized: number }>(
						sql`SELECT ${currentCredential} AS authorized FROM image_job WHERE id=${row.job_id}
						AND state='completed' AND save_hold IS NOT 'removed'
						AND (save_attempt IS NULL OR save_attempt=${row.writing_attempt})`,
					);
					// Before rejecting a candidate, inspect the fallback outside the write
					// transaction. A committed capture can fill a missing position offline.
					if (
						prior?.available &&
						prior.revision !== inspectedPrior &&
						(!valid || !job?.authorized || outcome.classification !== "verified")
					)
						return { updated: false, fallback: prior };
					if (
						!valid ||
						!prior ||
						!job ||
						(prior.available && (!job.authorized || outcome.classification !== "verified"))
					) {
						await removeOriginals(tx, row.job_id, revision);
						if (valid && prior && job?.authorized) await settle?.(tx, prior.classification);
						else await lostSingle(tx, row);
						return { updated: false, retired: revision };
					}
					retired = prior.revision;
					await removeOriginals(tx, row.job_id, retired);
				} else if (!valid) {
					await missing(tx, row);
					return { updated: false };
				}
				await tx.run(sql`UPDATE gallery_original SET ${clearReport}, classification=${outcome.classification},
					reason=${"reason" in outcome ? outcome.reason : null}, candidate=0 WHERE revision=${revision}`);
				await settle?.(tx, outcome.classification);
				return { updated: true, retired };
			});
		},
		// Explicit Remove owns its own cleanup and confirmation.
		retiredReplacements: (id: string) =>
			use((db) =>
				db.all<{ revision: string }>(sql`SELECT r.revision FROM gallery_original_removal r
					JOIN image_job j ON j.id=r.job_id WHERE r.job_id=${id} AND j.save_hold IS NOT 'removed'`),
			),
		finishRemoval: (revision: string) =>
			use((db) => db.run(sql`DELETE FROM gallery_original_removal WHERE revision=${revision}`)),
		recover: () =>
			write(async (tx) => {
				await tx.run(sql`DELETE FROM gallery_original WHERE NOT EXISTS (
					SELECT 1 FROM image_job WHERE id=gallery_original.job_id AND save_hold IS NOT 'removed')`);
				return tx.all<Row>(sql`SELECT * FROM gallery_original`);
			}),
		reidentify: (row: Row, identity: string) =>
			use((db) => identifyCapture(db, row.revision, identity)),
		missing: (row: Row) => write((tx) => missing(tx, row)),
	};
}
