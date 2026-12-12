import { sql } from "drizzle-orm";
import { standardProfile } from "../../shared/gallery/limits";
import {
	type LayerBox,
	layerManifestMembers,
	layerMetadataBytes,
} from "../../shared/gallery/positioned-layers";
import type { InstallationTransaction } from "./installation";

// Layer rows have their own bounds so raising their ceiling cannot expand ordinary image sets.
export const galleryPositionedSchema = `CREATE TABLE gallery_positioned (
	job_id TEXT PRIMARY KEY NOT NULL REFERENCES gallery_image(job_id),
	attempt TEXT NOT NULL,
	version INTEGER NOT NULL CHECK (version=1),
	requested INTEGER NOT NULL CHECK (typeof(requested)='integer' AND requested BETWEEN 2 AND ${layerManifestMembers}),
	delivered INTEGER NOT NULL CHECK (typeof(delivered)='integer' AND delivered BETWEEN 1 AND requested),
	metadata_size INTEGER NOT NULL CHECK (typeof(metadata_size)='integer' AND metadata_size BETWEEN 1 AND ${layerMetadataBytes}),
	metadata_digest TEXT NOT NULL CHECK (length(metadata_digest)=64 AND metadata_digest NOT GLOB '*[^0-9a-f]*')
)`;

export const galleryLayerMemberSchema = `CREATE TABLE gallery_layer_member (
	job_id TEXT NOT NULL REFERENCES gallery_positioned(job_id),
	position INTEGER NOT NULL CHECK (typeof(position)='integer' AND position BETWEEN 1 AND ${layerManifestMembers}),
	mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg') AND (position=1 OR mime='image/png')),
	width INTEGER NOT NULL CHECK (typeof(width)='integer' AND width BETWEEN 1 AND ${standardProfile.edge}),
	height INTEGER NOT NULL CHECK (typeof(height)='integer' AND height BETWEEN 1 AND ${standardProfile.edge}),
	size INTEGER NOT NULL CHECK (typeof(size)='integer' AND size BETWEEN 1 AND ${standardProfile.bytes}),
	digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
	box_left INTEGER,
	box_top INTEGER,
	box_right INTEGER,
	box_bottom INTEGER,
	CHECK (CASE WHEN position=1 THEN box_left IS NULL AND box_top IS NULL AND box_right IS NULL AND box_bottom IS NULL
		ELSE typeof(box_left)='integer' AND typeof(box_top)='integer' AND typeof(box_right)='integer' AND typeof(box_bottom)='integer'
			AND box_left>=0 AND box_top>=0 AND box_left<box_right AND box_top<box_bottom
			AND box_right<=${standardProfile.edge} AND box_bottom<=${standardProfile.edge} END),
	CHECK (width*height<=${standardProfile.pixels}),
	PRIMARY KEY (job_id,position)
)`;

export type PositionedHeader = {
	attempt: string;
	requested: number;
	delivered: number;
	metadata_size: number;
	metadata_digest: string;
};

export type PositionedMember = {
	position: number;
	mime: "image/png" | "image/jpeg";
	width: number;
	height: number;
	size: number;
	digest: string;
	box: LayerBox | null;
};

type LayerRow = Omit<PositionedMember, "box"> & {
	box_left: number;
	box_top: number;
	box_right: number;
	box_bottom: number;
};

export const positionedHeader = (db: Pick<InstallationTransaction, "get">, id: string) =>
	db.get<PositionedHeader>(sql`SELECT attempt,requested,delivered,metadata_size,metadata_digest
		FROM gallery_positioned WHERE job_id=${id} AND version=1`);

export async function positionedMembers(db: Pick<InstallationTransaction, "all">, id: string) {
	const rows = await db.all<LayerRow>(sql`SELECT position,mime,width,height,size,digest,
		box_left,box_top,box_right,box_bottom FROM gallery_layer_member WHERE job_id=${id} ORDER BY position`);
	return rows.map(
		({ box_left, box_top, box_right, box_bottom, ...member }): PositionedMember => ({
			...member,
			box: member.position === 1 ? null : [box_left, box_top, box_right, box_bottom],
		}),
	);
}

export async function deletePositionedManifest(tx: InstallationTransaction, id: string) {
	await tx.run(sql`DELETE FROM gallery_layer_member WHERE job_id=${id}`);
	await tx.run(sql`DELETE FROM gallery_positioned WHERE job_id=${id}`);
}

export async function writePositionedManifest(
	tx: InstallationTransaction,
	id: string,
	header: PositionedHeader,
	members: readonly PositionedMember[],
) {
	const [base] = members;
	await deletePositionedManifest(tx, id);
	await tx.run(sql`INSERT OR REPLACE INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at)
		VALUES (${id},'saved',${base.mime},${base.width},${base.height},${base.size},${base.digest},${Date.now()})`);
	await tx.run(sql`INSERT INTO gallery_positioned(job_id,attempt,version,requested,delivered,metadata_size,metadata_digest)
		VALUES (${id},${header.attempt},1,${header.requested},${header.delivered},${header.metadata_size},${header.metadata_digest})`);
	for (const { position, mime, width, height, size, digest, box } of members) {
		const [left, top, right, bottom] = box ?? [null, null, null, null];
		await tx.run(sql`INSERT INTO gallery_layer_member(job_id,position,mime,width,height,size,digest,box_left,box_top,box_right,box_bottom)
			VALUES (${id},${position},${mime},${width},${height},${size},${digest},${left},${top},${right},${bottom})`);
	}
}
