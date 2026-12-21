import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type {
	MemberOutcome,
	SetMime,
	SetPosition,
	SetProfile,
} from "../../shared/gallery/image-set";
import { ordinaryGallery } from "./gallery-ownership";
import type { Installation, InstallationTransaction } from "./installation";

/** A saved member's file and the try that wrote it. */
export type SavedMember = {
	position: SetPosition;
	state: "saved";
	writingAttempt: string;
	mime: SetMime;
	width: number;
	height: number;
	size: number;
	digest: string;
};
export type SetMember = SavedMember | Exclude<MemberOutcome, { state: "saved" }>;

/** One manifest revision: every requested position with its final outcome. */
export type SetManifest = {
	setAttempt: string;
	requested: number;
	delivered: number;
	profile: SetProfile;
	members: readonly SetMember[];
};

/** Identifies the committed manifest to the browser while keeping its storage token private. */
export const activitySetRevision = (attempt: string) =>
	createHash("sha256").update(attempt).digest("hex");

type Row = {
	position: number;
	state: SetMember["state"];
	reason: string | null;
	writingAttempt: string | null;
	mime: SetMime | null;
	width: number | null;
	height: number | null;
	size: number | null;
	digest: string | null;
};

const member = (row: Row): SetMember =>
	row.state === "saved"
		? {
				position: row.position,
				state: "saved",
				writingAttempt: row.writingAttempt as string,
				mime: row.mime as SetMime,
				width: row.width as number,
				height: row.height as number,
				size: row.size as number,
				digest: row.digest as string,
			}
		: ({ position: row.position, state: row.state, reason: row.reason } as SetMember);

/** The members a committed revision lists, in position order. */
export async function setMembers(
	db: Pick<InstallationTransaction, "all">,
	id: string,
	setAttempt: string,
) {
	const rows = await db.all<Row>(sql`SELECT position,state,reason,writing_attempt AS writingAttempt,
		mime,width,height,size,digest FROM gallery_member
		WHERE job_id=${id} AND set_attempt=${setAttempt} ORDER BY position`);
	return rows.map(member);
}

export const savedMembers = (members: readonly SetMember[]) =>
	members.filter((entry): entry is SavedMember => entry.state === "saved");

/** The file a saved member names, as `<writing attempt>/<position>`. */
export const fileKey = (writingAttempt: string, position: number) =>
	`${writingAttempt}/${position}`;

/**
 * Every member file the committed revision references, whatever the parent's state. A cleanup
 * unlinks a final member file only when this set does not contain it.
 */
export async function referencedFiles(db: Pick<InstallationTransaction, "all">, id: string) {
	const rows = await db.all<{ writingAttempt: string; position: number }>(sql`SELECT
		m.writing_attempt AS writingAttempt, m.position FROM gallery_member m
		JOIN gallery_image g ON g.job_id=m.job_id AND g.set_attempt=m.set_attempt
		WHERE m.job_id=${id} AND m.state='saved'`);
	return new Set(rows.map((row) => fileKey(row.writingAttempt, row.position)));
}

/**
 * Replace the job's manifest with this revision. The cover is its first saved member. A revision
 * that only fills missing positions keeps the set's saved time, so it keeps its place in Gallery.
 */
export async function writeRevision(
	tx: InstallationTransaction,
	id: string,
	set: SetManifest,
	keepSavedAt = false,
) {
	const cover = savedMembers(set.members)[0];
	if (!cover) throw new Error("A set publishes only with a saved member.");
	const previous = keepSavedAt
		? await tx.get<{ saved_at: number }>(sql`SELECT saved_at FROM gallery_image WHERE job_id=${id}`)
		: undefined;
	const savedAt = previous?.saved_at ?? Date.now();
	await deleteSetMembers(tx, id);
	await tx.run(sql`INSERT OR REPLACE INTO gallery_image
		(job_id,state,mime,width,height,size,digest,saved_at,set_attempt,requested,delivered,profile) VALUES
		(${id},'saved',${cover.mime},${cover.width},${cover.height},${cover.size},${cover.digest},${savedAt},
		${set.setAttempt},${set.requested},${set.delivered},${set.profile})`);
	for (const entry of set.members) {
		const saved = entry.state === "saved" ? entry : null;
		await tx.run(sql`INSERT INTO gallery_member
			(job_id,set_attempt,writing_attempt,position,state,reason,mime,width,height,size,digest)
			VALUES (${id},${set.setAttempt},${saved?.writingAttempt ?? null},${entry.position},${entry.state},
			${saved ? null : (entry as { reason: string }).reason},${saved?.mime ?? null},${saved?.width ?? null},
			${saved?.height ?? null},${saved?.size ?? null},${saved?.digest ?? null})`);
	}
}

export function deleteSetMembers(tx: InstallationTransaction, id: string) {
	return tx.run(sql`DELETE FROM gallery_member WHERE job_id=${id}`);
}

export type SetHeader = {
	setAttempt: string;
	requested: number;
	delivered: number;
	profile: SetProfile;
};

export function gallerySetStore({ use }: Installation) {
	const ordinary = ordinaryGallery(sql`gallery_image.job_id`);
	return {
		members: (id: string, setAttempt: string) => use((db) => setMembers(db, id, setAttempt)),
		async published(id: string, setAttempt: string) {
			return Boolean(
				await use((db) =>
					db.get(sql`SELECT 1 FROM gallery_image
				WHERE job_id=${id} AND set_attempt=${setAttempt}`),
				),
			);
		},
		async available(id: string, setAttempt: string) {
			return Boolean(
				await use((db) =>
					db.get(sql`SELECT 1 FROM gallery_image
				WHERE job_id=${id} AND set_attempt=${setAttempt} AND state='saved' AND ${ordinary}`),
				),
			);
		},
		/** The committed revision's header, if the job has a saved set. */
		header: (id: string) =>
			use((db) =>
				db.get<SetHeader>(sql`SELECT set_attempt AS setAttempt,requested,delivered,profile
					FROM gallery_image WHERE job_id=${id} AND set_attempt IS NOT NULL AND state='saved' AND ${ordinary}`),
			),
		unavailable: (id: string, setAttempt: string) =>
			use((db) =>
				db.run(sql`UPDATE gallery_image
			SET state='unavailable' WHERE job_id=${id} AND set_attempt=${setAttempt} AND state='saved' AND ${ordinary}`),
			),
	};
}
