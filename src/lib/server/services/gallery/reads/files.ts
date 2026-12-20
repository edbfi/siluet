import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { galleryImageLimits } from "../../../../shared/gallery/limits";
import {
	type GalleryRow,
	type GalleryUpdate,
	markUnavailable,
	refreshVideoIdentity,
} from "../../../db/gallery-items";
import { type BeforeImageBuffer, fileIdentity, memberStat, sameIdentity } from "../file-integrity";

export const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
export const filename = (id: string) => `gallery-${hash(id)}`;
export const originalPath = (directory: string, id: string) => join(directory, filename(id));
const absent = (error: unknown) =>
	error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ELOOP");

async function matchesSavedBytes(handle: FileHandle, row: GalleryRow, signal?: AbortSignal) {
	const digest = createHash("sha256");
	const buffer = Buffer.allocUnsafe(65536);
	let offset = 0;
	while (offset < row.size) {
		signal?.throwIfAborted();
		const { bytesRead } = await handle.read(
			buffer,
			0,
			Math.min(buffer.length, row.size - offset),
			offset,
		);
		signal?.throwIfAborted();
		if (!bytesRead) return false;
		digest.update(buffer.subarray(0, bytesRead));
		offset += bytesRead;
	}
	return digest.digest("hex") === row.digest;
}

export async function statFile(path: string, size: number) {
	try {
		const stat = await lstat(path, { bigint: true });
		if (stat.isFile() && stat.size === BigInt(size)) return stat;
	} catch (error) {
		if (!absent(error)) throw error;
	}
	return null;
}

/** A missing or replaced file can only invalidate the revision we inspected. */
export async function savedImageStat(directory: string, update: GalleryUpdate, row: GalleryRow) {
	const stat = await statFile(originalPath(directory, row.job_id), row.size);
	if (!stat) await markUnavailable(update, row);
	return stat;
}

/** HEAD must never read the video payload. The caller owns a returned handle. */
export async function checkedVideo(
	directory: string,
	update: GalleryUpdate,
	row: GalleryRow,
	metadataOnly = false,
	signal?: AbortSignal,
) {
	try {
		const handle = await open(
			originalPath(directory, row.job_id),
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		let valid = false;
		try {
			const stat = await handle.stat({ bigint: true });
			signal?.throwIfAborted();
			if (stat.isFile() && stat.size === BigInt(row.size)) {
				const signature = fileIdentity(stat);
				valid = signature === row.file_identity;
				if (!valid) {
					// HEAD cannot read payload. GET or Gallery reconciliation can verify changed metadata.
					if (metadataOnly) return null;
					const matches = await matchesSavedBytes(handle, row, signal);
					if (fileIdentity(await handle.stat({ bigint: true })) !== signature) {
						throw new Error("The saved video changed during verification.");
					}
					if (matches) {
						valid = Boolean(await refreshVideoIdentity(update, row, signature));
						if (!valid) return null;
					}
				}
			}
			if (valid) return { handle, size: row.size, digest: row.digest };
		} finally {
			if (!valid) await handle.close();
		}
	} catch (error) {
		if (!absent(error)) throw error;
	}
	await markUnavailable(update, row);
	return null;
}

export async function checkedImage(
	directory: string,
	update: GalleryUpdate,
	row: GalleryRow,
	signal?: AbortSignal,
	beforeBuffer?: BeforeImageBuffer,
) {
	try {
		const file = await open(
			originalPath(directory, row.job_id),
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			const info = await file.stat({ bigint: true });
			if (info.isFile() && info.size === BigInt(row.size)) {
				const wait = beforeBuffer?.();
				if (wait) await wait;
				signal?.throwIfAborted();
				// Reclaim finished 8K covers before the next large Gallery read.
				if (row.size > galleryImageLimits.bytes) Bun.gc(true);
				const bytes = await file.readFile({ signal });
				if (hash(bytes) === row.digest) return bytes;
				const current = await memberStat(originalPath(directory, row.job_id));
				if (current?.isFile() && !sameIdentity(info, current))
					throw new Error("The saved image changed during verification.");
			}
		} finally {
			await file.close();
		}
	} catch (error) {
		if (!absent(error)) throw error;
	}
	await markUnavailable(update, row);
	return null;
}

/** Check a standalone file using only the supplied update callback, including inside a write transaction. */
export async function singleAvailable(
	directory: string,
	update: GalleryUpdate,
	row: GalleryRow,
	metadataOnly = false,
) {
	if (row.state !== "saved") return false;
	if (row.mime !== "video/mp4") return Boolean(await savedImageStat(directory, update, row));
	const video = await checkedVideo(directory, update, row, metadataOnly);
	await video?.handle.close();
	return Boolean(video);
}
