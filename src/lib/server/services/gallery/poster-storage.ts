import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { thumbnailByteLimit } from "../../../shared/gallery/limits";

type Video = { job_id: string; digest: string; saved_at: number };
export const posterFilename = /^poster-[0-9a-f]{64}(?:\.part)?$/;
// File identity can change after a metadata-only repair. Save time and digest stay stable.
export function posterRevision(row: Video) {
	return createHash("sha256")
		.update(JSON.stringify([row.job_id, row.saved_at, row.digest]))
		.digest("hex");
}
export const posterName = (row: Video) => `poster-${posterRevision(row)}`;

// A single private record keeps the checksum and WebP atomic. Detect damaged
// pixels without acquiring a decoder or touching the original video.
const digestBytes = 32;
export const posterRecordSize = (bytes: Buffer) => digestBytes + bytes.length;
const validLength = (size: number) =>
	size > digestBytes && size <= thumbnailByteLimit + digestBytes;
const checksum = (row: Video, bytes: Buffer) =>
	createHash("sha256").update(posterRevision(row)).update(bytes).digest();

export async function hasPoster(directory: string, row: Video) {
	const info = await lstat(join(directory, posterName(row))).catch(() => null);
	return Boolean(info?.isFile() && validLength(info.size));
}

/** Only read the disposable derivative. Reject replaced links and unbounded files. */
export async function readPoster(directory: string, row: Video) {
	const file = await open(
		join(directory, posterName(row)),
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	).catch(() => null);
	if (!file) return null;
	try {
		const info = await file.stat();
		if (!info.isFile() || !validLength(info.size)) return null;
		const record = Buffer.alloc(info.size);
		if ((await file.read(record)).bytesRead !== record.length) return null;
		const bytes = record.subarray(digestBytes);
		return checksum(row, bytes).equals(record.subarray(0, digestBytes)) ? bytes : null;
	} catch {
		// An unreadable preview must never prevent access to a saved original.
		return null;
	} finally {
		await file.close().catch(() => {});
	}
}

/** The installation write lock serializes captures, publication, removal and startup. */
export async function publishPoster(directory: string, row: Video, bytes: Buffer) {
	if (await readPoster(directory, row)) return false;
	const path = join(directory, posterName(row));
	const part = `${path}.part`;
	try {
		await writeFile(part, Buffer.concat([checksum(row, bytes), bytes]), {
			flag: "wx",
			mode: 0o600,
		});
		await rename(part, path);
		return true;
	} finally {
		await rm(part, { force: true });
	}
}
