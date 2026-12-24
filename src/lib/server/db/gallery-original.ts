import { sql } from "drizzle-orm";
import { klingSetKey } from "../../shared/gallery/kling-image-set";
import { layerOperation } from "../../shared/gallery/positioned-layers";
import {
	isProductionOriginal,
	permitsProductionOriginal,
} from "../services/queue/contracts/original-claim";
import { capture } from "../services/queue/contracts/original-delivery";
import { ordinaryGallery } from "./gallery-ownership";
import { currentCredential, type ImageJob, videoJobSql } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import { pairBatchLimit, settledPairBatch } from "./pair-batch";
import { firstPairWork, seedanceCompletionWork } from "./pair-completion";
import { removalReservations } from "./pair-removal-receipt";
import { availableReviewSignerIn } from "./review-signature";
import { pairMarkerPresent, saveEnd, singleSaveEnabled } from "./set-retry";

/** Only facts needed to check an interrupted layer after a restart. */
export type LayerReport = {
	reported_width: number | null;
	reported_height: number | null;
	report_mismatch: 0 | 1;
};

type ReviewedJob = ImageJob & { binding?: string };

/** Authenticate the full row under the installation lock. A committed capture
 * can be classified locally without a provider key, deadline or staging charge. */
export async function currentOriginal(
	db: Pick<InstallationTransaction, "get">,
	job: ReviewedJob | string,
	attempt?: string,
) {
	const identity = typeof job === "string" ? sql`id=${job}` : sameDelivery(job);
	const transfer =
		attempt === undefined
			? sql.empty()
			: sql`AND save_hold IS NULL AND save_due IS NOT NULL
				AND save_attempt=${attempt} AND ${currentCredential}
				AND EXISTS (SELECT 1 FROM gallery_staging WHERE job_id=image_job.id AND media_position=0 AND attempt=${attempt}
					AND bytes=${capture.bytes})`;
	const row = await db.get<ReviewedJob>(sql`SELECT * FROM image_job WHERE ${identity}
		AND state='completed' AND NOT ${pairMarkerPresent} ${transfer}`);
	if (!row) return;
	const sign = await availableReviewSignerIn(db);
	return sign && (await permitsProductionOriginal(row, async () => sign)) ? row : undefined;
}

export function currentDelivery(
	db: Pick<InstallationTransaction, "get">,
	job: ReviewedJob,
	attempt?: string,
) {
	// Jobs can finish classifying captured layers after a failed composition.
	const hold =
		!attempt && job.operation === layerOperation && job.save_hold !== "removed"
			? job.save_hold
			: null;
	return db.get<{
		deadline: number | null;
	}>(sql`SELECT ${saveEnd} AS deadline FROM image_job WHERE ${sameDelivery(job)}
		AND state='completed' AND NOT ${pairMarkerPresent} AND save_hold IS ${hold} AND save_attempt IS ${attempt ?? null}
		AND ${attempt ? currentCredential : sql`save_due IS ${job.save_due} AND save_outcome IS ${job.save_outcome}`}`);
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
	/** Keep only the retry cutoff while classification is pending, never the signed URL. */
	retryUntil?: number;
	reviewed?: ReviewedJob;
};
export type Classification =
	| { classification: "verified" }
	| {
			classification: "unsupported";
			reason: "format" | "codec" | "duration" | "dimensions" | "size" | "profile";
	  }
	| { classification: "damaged"; reason: "container" | "decode" };
export type Identity = { file_identity: string; size: number; digest: string; revision: string };
export type { Row as OriginalRow };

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

/** Retired replacements alone never authorize removing the job's current files. */
export async function pendingOriginalRemovals(
	db: Pick<InstallationTransaction, "all">,
	ids: readonly string[],
) {
	if (!ids.length) return [];
	const rows = await db.all<{
		id: string;
	}>(sql`SELECT DISTINCT image_job.id FROM gallery_original_removal r
		JOIN image_job ON image_job.id=r.job_id WHERE image_job.save_hold='removed' AND NOT ${pairMarkerPresent} AND image_job.id IN (${sql.join(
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

// A pair tombstone may still own a charged position. Generic cleanup
// cannot unlink it or discard the record even when the trial is disabled.
const unownedRevision = sql`NOT EXISTS (SELECT 1 FROM gallery_original WHERE revision=gallery_original_removal.revision)`;
const ordinaryRemoval = ordinaryGallery(sql`gallery_original_removal.job_id`);

type DiscardMode = "ordinary" | "seedance-discard";

// A surviving member may be the last record of a publication. Keep the
// revision even when its original or job disappeared or changed owners.
async function pairClaims(
	db: Pick<InstallationTransaction, "get" | "all">,
	mode: DiscardMode = "ordinary",
) {
	const reserved = await removalReservations(db);
	if (!reserved) return;
	const pending = reserved.size > 0;
	for (const { revision } of await db.all<{
		revision: string;
	}>(sql`SELECT m.revision FROM gallery_pair_member m
		WHERE m.revision IS NOT NULL AND NOT EXISTS (SELECT 1 FROM gallery_original o
			WHERE o.job_id=m.job_id AND o.position=m.position AND o.revision=m.revision AND o.candidate=0)`))
		reserved.add(revision);
	// A displaced file may have lost its tombstone. Check the raw envelope
	// too, so escaped or duplicate keys cannot hide an unresolved retirement.
	for (const { job_id, position, details } of await db.all<{
		job_id: string;
		position: number;
		details: string;
	}>(sql`SELECT job_id,position,details FROM gallery_pair_member
		WHERE instr(details,'retirement') OR instr(details,'previousRevision') OR instr(details,'\\u')
		${
			mode === "seedance-discard"
				? sql`OR EXISTS (SELECT 1 FROM gallery_original o
			WHERE o.job_id=gallery_pair_member.job_id AND o.position=gallery_pair_member.position AND o.candidate=1)`
				: sql.empty()
		}`)) {
		const work = await firstPairWork(db, job_id, Number.MAX_SAFE_INTEGER, "settle");
		if (!work && mode === "seedance-discard") {
			// firstPairWork only reads HappyWan pairs. A Seedance replacement
			// reserves the damaged original and any pending candidate.
			const pair = await seedanceCompletionWork(db, job_id, Number.MAX_SAFE_INTEGER, "settle");
			const prior = pair?.members.find((m) => m.position === position);
			if (
				!prior?.original ||
				prior.rank === null ||
				prior.classification !== "damaged" ||
				prior.retirement ||
				(prior.due === null && !prior.cleanup && !prior.candidate) ||
				details !== JSON.stringify({ retryUntil: prior.cutoff, previousRevision: prior.original })
			)
				return;
			reserved.add(prior.original);
			if (prior.candidate) reserved.add(prior.candidate.revision);
			continue;
		}
		const member = work?.members.find((m) => m.position === position);
		if (!member?.original) return;
		if (member.retirement) reserved.add(member.retirement.revision);
		else if (
			details !== JSON.stringify({ retryUntil: member.cutoff, previousRevision: member.original })
		)
			return;
		reserved.add(member.original);
	}
	return { reserved, pending };
}

function discardOriginal(
	use: Installation["use"],
	revision: string,
	unlink: () => Promise<void>,
	mode: DiscardMode,
) {
	return use(async (db) => {
		if (
			await db.get(
				sql`SELECT 1 FROM gallery_original WHERE revision=${revision} UNION ALL SELECT 1 FROM gallery_original_removal WHERE revision=${revision}`,
			)
		)
			return;
		const reserved = (await pairClaims(db, mode))?.reserved;
		if (!reserved) throw Error("Uncertain revision ownership");
		if (!reserved.has(revision)) await unlink();
	});
}

// Only the offline publisher may recognize a Seedance replacement during rollback.
export function discardSeedanceCapture(
	{ use }: Installation,
	revision: string,
	unlink: () => Promise<void>,
) {
	originalName(revision);
	return discardOriginal(use, revision, unlink, "seedance-discard");
}

/** The caller must retire the files before this transaction commits. */
export async function retiringOriginals(tx: InstallationTransaction, id?: string) {
	const candidates = await tx.all<{
		job_id: string;
		revision: string;
	}>(sql`SELECT job_id,revision FROM gallery_original_removal WHERE ${ordinaryRemoval}
			${id === undefined ? sql.empty() : sql`AND job_id=${id}`}`);
	if (!candidates.length) return [];
	const reserved = (await pairClaims(tx))?.reserved;
	if (!reserved) return [];
	const rows = [];
	for (const row of candidates) {
		if (
			!reserved.has(row.revision) &&
			(await tx.get(
				sql`DELETE FROM gallery_original_removal WHERE job_id=${row.job_id} AND revision=${row.revision} AND ${unownedRevision} RETURNING revision`,
			))
		)
			rows.push(row);
	}
	return rows;
}

const singleWithoutPreview = sql`NOT ${pairMarkerPresent}
	AND operation IS NOT ${layerOperation} AND operation IS NOT ${klingSetKey.operation}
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
		sql`UPDATE gallery_original SET file_identity=${signature} WHERE revision=${revision} AND ${ordinaryCapture}`,
	);
}

async function missing(tx: InstallationTransaction, row: Row) {
	const changed = await tx.get(
		row.candidate
			? sql`DELETE FROM gallery_original WHERE revision=${row.revision} AND candidate=1 AND ${ordinaryCapture} RETURNING revision`
			: sql`UPDATE gallery_original SET available=0, ${clearReport}
				WHERE revision=${row.revision} AND available=1 AND ${ordinaryCapture} RETURNING revision`,
	);
	if (changed) await lostSingle(tx, row);
}

// Recheck the parent at classification and delivery. A reader may still
// have a revision it read before the pair was marked.
export const ordinaryCapture = sql`EXISTS (SELECT 1 FROM image_job
	WHERE image_job.id=gallery_original.job_id AND NOT ${pairMarkerPresent})`;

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
		get: (id: string, position: number) =>
			use((db) => db.get<Row>(sql`${primary(id, position)} AND ${ordinaryCapture}`)),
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
			AND writing_attempt=${attempt} AND classification='pending' AND available=1 AND ${ordinaryCapture} ORDER BY position`),
			),
		pending: () =>
			use((db) =>
				db.all<Row>(
					sql`SELECT * FROM gallery_original WHERE classification='pending' AND available=1
					AND ${ordinaryCapture} ORDER BY job_id,position`,
				),
			),
		async publish(claim: OriginalClaim, file: Identity, unchanged: () => Promise<boolean>) {
			const { jobId, position, attempt, kind, previousRevision, report, retryUntil } = claim;
			return write(async (tx) => {
				const authority =
					await tx.get(sql`SELECT 1 FROM image_job WHERE id=${jobId} AND state='completed' AND ${singleSaveEnabled}
					AND save_attempt=${attempt} AND save_hold IS NULL AND ${currentCredential}
					AND (CASE WHEN ${videoJobSql} THEN 'video' ELSE 'image' END)=${kind}`);
				if (!authority || (claim.reviewed && !(await currentDelivery(tx, claim.reviewed, attempt))))
					return false;
				if (
					isProductionOriginal(jobId) &&
					(!claim.single ||
						position !== 1 ||
						!attempt ||
						claim.reviewed?.id !== jobId ||
						!(await currentOriginal(tx, claim.reviewed, attempt)))
				)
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
					await tx.run(sql`UPDATE image_job SET save_attempt=NULL,save_claimed_at=NULL,save_due=NULL,
					save_outcome=${retryUntil === undefined ? sql`save_outcome` : JSON.stringify({ retryUntil })}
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
				const row = await tx.get<Row>(sql`${byRevision(revision)} AND ${ordinaryCapture}`);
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
					JOIN image_job ON image_job.id=r.job_id WHERE r.job_id=${id} AND image_job.save_hold IS NOT 'removed' AND NOT ${pairMarkerPresent}`),
			),
		// Startup may remove abandoned poster scratch beside a signed video
		// even after local loss cleared its publication dimensions.
		ownsPairVideo: (id: string, revision: string) =>
			use(async (db) => {
				const work = await firstPairWork(db, id, Number.MAX_SAFE_INTEGER, "settle");
				const video = work?.members.find((m) => m.position === 1);
				if (
					!video ||
					video.original !== revision ||
					video.classification !== "verified" ||
					video.retirement ||
					video.details !== JSON.stringify({ retryUntil: video.cutoff })
				)
					return false;
				return !(await db.get(sql`SELECT 1 FROM gallery_original_removal WHERE revision=${revision}
					UNION ALL SELECT 1 FROM gallery_pair_member WHERE revision=${revision} AND (job_id<>${id} OR position<>1) LIMIT 1`));
			}),
		pairRemovals: () =>
			use(async (db) => {
				const claims = await pairClaims(db);
				if (!claims) return { reservations: undefined, paired: true };
				// Without a publication, only the authenticated private record can
				// identify these files. Joint removal deliberately detached them.
				const unpublished = await db.all<{
					job_id: string;
				}>(sql`SELECT DISTINCT m.job_id FROM gallery_pair_member m
                    WHERE m.revision IS NULL AND (m.outcome IN ('captured','damaged','unavailable','saved')
                        OR (m.outcome='unsupported' AND m.hold IS NULL))
                    AND NOT EXISTS (SELECT 1 FROM image_job j WHERE j.id=m.job_id AND j.save_hold='removed')`);
				for (let i = 0; i < unpublished.length; i += pairBatchLimit) {
					const ids = unpublished.slice(i, i + pairBatchLimit).map((m) => m.job_id);
					const work = await settledPairBatch(db, ids, Number.MAX_SAFE_INTEGER);
					if (work.size !== ids.length) return { reservations: undefined, paired: true };
				}
				const keep = claims.reserved;
				// A transfer partial has a private name unrelated to its staging token.
				const paired =
					claims.pending ||
					!!(await db.get(
						sql`SELECT 1 FROM gallery_staging WHERE media_position>0 AND attempt IS NOT NULL LIMIT 1`,
					));
				for (const { revision } of await db.all<{ revision: string }>(
					sql`SELECT revision FROM gallery_original_removal`,
				))
					keep.add(revision);
				return { reservations: keep, paired };
			}),
		discard(revision: string, unlink: () => Promise<void>) {
			return discardOriginal(use, revision, unlink, "ordinary");
		},
		finishRemoval(revision: string, unlink?: () => Promise<void>) {
			return write(async (tx) => {
				if ((await pairClaims(tx))?.reserved.has(revision) !== false) return;
				if (
					await tx.get(
						sql`DELETE FROM gallery_original_removal WHERE revision=${revision} AND ${ordinaryRemoval} AND ${unownedRevision} RETURNING revision`,
					)
				)
					await unlink?.();
			});
		},
		recover: () =>
			write(async (tx) => {
				await tx.run(sql`DELETE FROM gallery_original WHERE ${ordinaryGallery(sql`gallery_original.job_id`)}
					AND NOT EXISTS (SELECT 1 FROM image_job WHERE id=gallery_original.job_id AND save_hold IS NOT 'removed')`);
				return tx.all<Row & { ordinary: number }>(
					sql`SELECT *,${ordinaryCapture} AS ordinary FROM gallery_original`,
				);
			}),
		reidentify: (row: Row, identity: string) =>
			use((db) => identifyCapture(db, row.revision, identity)),
		missing: (row: Row) => write((tx) => missing(tx, row)),
	};
}
