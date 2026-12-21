import { type SQL, sql } from "drizzle-orm";
import type { SetMime, SetProfile } from "../../shared/gallery/image-set";
import type { SavedVideoFormat } from "../../shared/gallery/video-format";
import { extensionWorkEnabled } from "./extension-trial";
import { removeOriginals } from "./gallery-original";
import { ordinaryGallery, ordinaryOwner } from "./gallery-ownership";
import type { PositionedHeader } from "./gallery-positioned";
import { cancelMissingRetry } from "./gallery-staging";
import { currentCredential } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { pairMarkerPresent, singleSaveEnabled } from "./set-retry";

type Reader = Pick<InstallationTransaction, "get">;

// These updates end with the revision predicate. Live readers must also
// recheck ownership after file I/O. Publication and recovery own the lock.
export type GalleryUpdate = (statement: SQL) => Promise<unknown>;
export function liveUpdate({ use }: Installation): GalleryUpdate {
	return (statement) =>
		use((db) =>
			db.get(sql`${statement} AND ${ordinaryGallery(sql`gallery_image.job_id`)} RETURNING 1`),
		);
}

export function lockedUpdate(tx: Reader): GalleryUpdate {
	return (statement) => tx.get(sql`${statement} RETURNING 1`);
}

export type GalleryRow = {
	width: number;
	height: number;
	mime: SetMime | "video/mp4";
	duration: number | null;
	file_identity: string | null;
	video_codec: SavedVideoFormat["codec"] | null;
	video_colour: SavedVideoFormat["colour"] | null;
	set_attempt: string | null;
	requested: number | null;
	delivered: number | null;
	profile: SetProfile | null;
	job_id: string;
	state: "saved" | "deleting" | "unavailable";
	size: number;
	digest: string;
	saved_at: number;
};

export type PositionedRow = GalleryRow & { positioned_attempt: string | null };
export type GalleryItem = PositionedRow & {
	job_provider: string | null;
	job_model: string | null;
	job_operation: string | null;
};

const ordinary = ordinaryGallery(sql`g.job_id`);
const withPositioned = sql`SELECT g.*, p.attempt AS positioned_attempt FROM gallery_image g
	LEFT JOIN gallery_positioned p ON p.job_id=g.job_id`;
const withJob = sql`SELECT g.*, j.provider AS job_provider, j.model AS job_model,
	j.operation AS job_operation, p.attempt AS positioned_attempt FROM gallery_image g
	LEFT JOIN image_job j ON j.id=g.job_id LEFT JOIN gallery_positioned p ON p.job_id=g.job_id`;

export const galleryRow = (db: Reader, id: string) =>
	db.get<GalleryRow>(sql`SELECT * FROM gallery_image WHERE job_id=${id}`);
export const galleryWithPosition = (db: Reader, id: string) =>
	db.get<PositionedRow>(sql`${withPositioned} WHERE g.job_id=${id}`);
export const galleryMedia = (db: Reader, id: string) =>
	db.get<PositionedRow>(sql`${withPositioned} WHERE g.job_id=${id} AND ${ordinary}`);
export const galleryWithJob = (db: Reader, id: string) =>
	db.get<GalleryItem>(sql`${withJob} WHERE g.job_id=${id} AND ${ordinary}`);
export const galleryList = (db: Pick<InstallationTransaction, "all">) =>
	db.all<GalleryItem>(
		sql`${withJob} WHERE g.state != 'deleting' AND ${ordinary} ORDER BY g.saved_at DESC, g.job_id`,
	);
// One ownership check for the whole grid after filesystem reads, including
// unavailable rows whose state may have changed during inspection.
export async function visibleGalleryIds(db: Pick<InstallationTransaction, "all">) {
	const rows = await db.all<{ job_id: string }>(sql`SELECT g.job_id FROM gallery_image g
		WHERE g.state!='deleting' AND ${ordinary}`);
	return new Set(rows.map((row) => row.job_id));
}
export const recoveryRows = (tx: InstallationTransaction) =>
	tx.all<GalleryRow>(sql`SELECT * FROM gallery_image`);
export const unavailableSet = (db: Reader, id: string) =>
	db.get<GalleryRow>(
		sql`SELECT * FROM gallery_image g WHERE g.job_id=${id} AND ${ordinary} AND state='unavailable' AND set_attempt IS NOT NULL`,
	);
export const galleryJob = (db: Reader, id: string) =>
	db.get<{ provider: string; model: string; operation: string | null }>(
		sql`SELECT provider, model, operation FROM image_job WHERE id=${id} AND NOT ${pairMarkerPresent}`,
	);

export function currentPositioned(db: Reader, id: string, header: PositionedHeader) {
	return db.get(sql`SELECT 1 FROM gallery_image g JOIN gallery_positioned p ON p.job_id=g.job_id
		WHERE g.job_id=${id} AND ${ordinary} AND g.state='saved' AND p.attempt=${header.attempt}`);
}

export function currentPublication(db: Reader, row: PositionedRow) {
	return db.get(sql`${withPositioned} WHERE g.job_id=${row.job_id} AND ${ordinary} AND g.state='saved'
		AND g.digest=${row.digest} AND g.saved_at=${row.saved_at}
		AND g.set_attempt IS ${row.set_attempt} AND p.attempt IS ${row.positioned_attempt}`);
}

export async function markUnavailable(update: GalleryUpdate, row: GalleryRow) {
	await update(sql`UPDATE gallery_image SET state='unavailable' WHERE job_id=${row.job_id}
		AND state='saved' AND saved_at=${row.saved_at} AND digest=${row.digest} AND file_identity IS ${row.file_identity}`);
}

export async function markPositionedUnavailable(
	update: GalleryUpdate,
	id: string,
	header: PositionedHeader,
) {
	await update(sql`UPDATE gallery_image SET state='unavailable' WHERE job_id=${id} AND state='saved'
		AND EXISTS (SELECT 1 FROM gallery_positioned WHERE job_id=${id} AND attempt=${header.attempt})`);
}

export function refreshVideoIdentity(update: GalleryUpdate, row: GalleryRow, signature: string) {
	return update(sql`UPDATE gallery_image SET file_identity=${signature} WHERE job_id=${row.job_id}
		AND state='saved' AND saved_at=${row.saved_at} AND digest=${row.digest} AND file_identity IN (${row.file_identity},${signature})`);
}

// Clear the claimed attempt and the intent it carried out, ending Save's phase. Remove's hold, a
// newer claim or a replaced key make this miss, so the attempt publishes nothing.
// An extension requires a verified video claim in this transaction even in the trial.
export async function fence(
	tx: InstallationTransaction,
	id: string,
	token: string,
	extensionAuthorized = false,
) {
	return Boolean(
		await tx.get(sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL, save_due=NULL, save_tries=0,
		save_outcome=NULL, phase_changed_at=${Date.now()}
		WHERE id=${id} AND save_attempt=${token} AND save_hold IS NULL AND ${currentCredential}
		AND ${singleSaveEnabled} AND ${extensionWorkEnabled(extensionAuthorized)} RETURNING id`),
	);
}

export function saveImage(
	tx: InstallationTransaction,
	id: string,
	info: { mime: SetMime; width: number; height: number },
	size: number,
	digest: string,
) {
	return tx.run(sql`INSERT OR REPLACE INTO gallery_image
		(job_id,state,mime,width,height,size,digest,saved_at) VALUES
		(${id},'saved',${info.mime},${info.width},${info.height},${size},${digest},${Date.now()})`);
}

export function saveVideo(
	tx: InstallationTransaction,
	id: string,
	info: Pick<GalleryRow, "width" | "height" | "size" | "digest"> &
		Partial<SavedVideoFormat> & { duration: number },
	signature: string,
) {
	return tx.run(sql`INSERT OR REPLACE INTO gallery_image
		(job_id,state,mime,width,height,size,digest,saved_at,duration,file_identity,video_codec,video_colour)
		VALUES (${id},'saved','video/mp4',${info.width},${info.height},${info.size},${info.digest},${Date.now()},
		${info.duration},${signature},${info.codec ?? null},${info.colour ?? null})`);
}

export async function beginRemoval(tx: InstallationTransaction, id: string) {
	// Ordinary removal cannot fence member attempts or retire pair publications.
	if (!(await ordinaryOwner(tx, id))) return false;
	await tx.run(sql`UPDATE image_job SET save_hold='removed', save_due=NULL, save_attempt=NULL,
		save_outcome=CASE WHEN json_type(save_outcome,'$.captureSet') IS NULL
			AND json_type(save_outcome,'$.preview') IS NULL THEN save_outcome END,
		save_claimed_at=NULL
		WHERE id=${id}`);
	await cancelMissingRetry(tx, id);
	await tx.run(sql`UPDATE gallery_image SET state='deleting' WHERE job_id=${id}`);
	await removeOriginals(tx, id);
	return true;
}

export function finishRemoval(tx: InstallationTransaction, id: string) {
	return tx.run(sql`DELETE FROM gallery_image WHERE job_id=${id} AND state='deleting'`);
}
