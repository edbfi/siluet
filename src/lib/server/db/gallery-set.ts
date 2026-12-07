import { sql } from "drizzle-orm";
import type { SetPosition } from "../../shared/gallery/kling-image-set";
import type { Installation, InstallationTransaction } from "./installation";

export type GalleryMember = {
	position: SetPosition;
	mime: "image/png";
	width: number;
	height: number;
	size: number;
	digest: string;
};

export function setMembers(db: Pick<InstallationTransaction, "all">, id: string, attempt: string) {
	return db.all<GalleryMember>(sql`SELECT position,mime,width,height,size,digest FROM gallery_member
		WHERE job_id=${id} AND attempt=${attempt} ORDER BY position`);
}

export async function insertSet(
	tx: InstallationTransaction,
	id: string,
	attempt: string,
	first: GalleryMember,
	second: GalleryMember,
) {
	await deleteSetMembers(tx, id);
	await tx.run(sql`INSERT OR REPLACE INTO gallery_image
		(job_id,state,mime,width,height,size,digest,saved_at,set_attempt) VALUES
		(${id},'saved',${first.mime},${first.width},${first.height},${first.size},${first.digest},${Date.now()},${attempt})`);
	for (const member of [first, second])
		await tx.run(sql`INSERT INTO gallery_member (job_id,attempt,position,mime,width,height,size,digest)
			VALUES (${id},${attempt},${member.position},${member.mime},${member.width},${member.height},${member.size},${member.digest})`);
}

export function deleteSetMembers(tx: InstallationTransaction, id: string) {
	return tx.run(sql`DELETE FROM gallery_member WHERE job_id=${id}`);
}

export function gallerySetStore({ use }: Installation) {
	return {
		members: (id: string, attempt: string) => use((db) => setMembers(db, id, attempt)),
		async published(id: string, attempt: string) {
			return Boolean(
				await use((db) =>
					db.get(sql`SELECT 1 FROM gallery_image
				WHERE job_id=${id} AND set_attempt=${attempt}`),
				),
			);
		},
		async available(id: string, attempt: string) {
			return Boolean(
				await use((db) =>
					db.get(sql`SELECT 1 FROM gallery_image
				WHERE job_id=${id} AND set_attempt=${attempt} AND state='saved'`),
				),
			);
		},
		unavailable: (id: string, attempt: string) =>
			use((db) =>
				db.run(sql`UPDATE gallery_image
			SET state='unavailable' WHERE job_id=${id} AND set_attempt=${attempt} AND state='saved'`),
			),
	};
}
