import { sql } from "drizzle-orm";
import { currentCredential, videoJobSql } from "./image-job-store";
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

export type OriginalClaim = {
	jobId: string;
	position: number;
	attempt: string;
	kind: "image" | "video";
	previousRevision?: string;
};
export type Classification =
	| { classification: "verified" }
	| {
			classification: "unsupported";
			reason: "format" | "codec" | "duration" | "dimensions" | "size" | "profile";
	  }
	| { classification: "damaged"; reason: "container" | "decode" };
type Identity = { file_identity: string; size: number; digest: string; revision: string };
type Row = Identity & {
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
	return tx.all<{ revision: string }>(
		id === undefined
			? sql`DELETE FROM gallery_original_removal RETURNING revision`
			: sql`DELETE FROM gallery_original_removal WHERE job_id=${id} RETURNING revision`,
	);
}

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
		pending: () =>
			use((db) =>
				db.all<Row>(
					sql`SELECT * FROM gallery_original WHERE classification='pending' AND available=1 ORDER BY job_id,position`,
				),
			),
		async publish(claim: OriginalClaim, file: Identity, unchanged: () => Promise<boolean>) {
			const { jobId, position, attempt, kind, previousRevision } = claim;
			return write(async (tx) => {
				const authority =
					await tx.get(sql`SELECT 1 FROM image_job WHERE id=${jobId} AND state='completed'
					AND save_attempt=${attempt} AND save_hold IS NULL AND ${currentCredential}
					AND (CASE WHEN ${videoJobSql} THEN 'video' ELSE 'image' END)=${kind}`);
				if (!authority) return false;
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
				await tx.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
					VALUES(${jobId},${position},${file.revision},${attempt},${kind},${file.size},${file.file_identity},${file.digest},'pending',1,${current ? 1 : 0})`);
				return true;
			});
		},
		/** A committed capture can fill a missing position offline. Only a verified
		 * retry with current authority may displace an available copy. */
		classify(revision: string, outcome: Classification, unchanged: () => Promise<boolean>) {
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
					if (
						!valid ||
						!prior ||
						!job ||
						(prior.available && (!job.authorized || outcome.classification !== "verified"))
					) {
						await removeOriginals(tx, row.job_id, revision);
						return { updated: false, retired: revision };
					}
					retired = prior.revision;
					await removeOriginals(tx, row.job_id, retired);
				} else if (!valid) {
					await tx.run(sql`UPDATE gallery_original SET available=0 WHERE revision=${revision}`);
					return { updated: false };
				}
				await tx.run(sql`UPDATE gallery_original SET classification=${outcome.classification},
					reason=${"reason" in outcome ? outcome.reason : null}, candidate=0 WHERE revision=${revision}`);
				return { updated: true, retired };
			});
		},
		finishRemoval: (revision: string) =>
			use((db) => db.run(sql`DELETE FROM gallery_original_removal WHERE revision=${revision}`)),
		recover: () =>
			write(async (tx) => {
				await tx.run(sql`DELETE FROM gallery_original WHERE NOT EXISTS (
					SELECT 1 FROM image_job WHERE id=gallery_original.job_id AND save_hold IS NOT 'removed')`);
				return tx.all<Row>(sql`SELECT * FROM gallery_original`);
			}),
		reidentify: (row: Row, identity: string) =>
			use((db) =>
				db.run(
					sql`UPDATE gallery_original SET file_identity=${identity} WHERE revision=${row.revision}`,
				),
			),
		missing: (row: Row) =>
			use((db) =>
				db.run(
					row.candidate
						? sql`DELETE FROM gallery_original WHERE revision=${row.revision} AND candidate=1`
						: sql`UPDATE gallery_original SET available=0 WHERE revision=${row.revision}`,
				),
			),
	};
}
