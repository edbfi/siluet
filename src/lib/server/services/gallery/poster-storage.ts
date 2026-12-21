import { createHash } from "node:crypto";
import { constants, linkSync, lstatSync } from "node:fs";
import { lstat, open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { thumbnailByteLimit } from "../../../shared/gallery/limits";
import { closeAfterFailure } from "../media-staging/disk-space";
import { sameIdentity } from "./file-integrity";
import { pairPosterName } from "./pair-poster-name";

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
const checksum = (binding: string, bytes: Buffer) =>
	createHash("sha256").update(binding).update(bytes).digest();

export const hasPoster = (directory: string, row: Video) =>
	present(join(directory, posterName(row)));
export const hasPairPoster = (directory: string, revision: string) =>
	present(join(directory, pairPosterName(revision)));
async function present(path: string) {
	const info = await lstat(path).catch(() => null);
	return Boolean(info?.isFile() && validLength(info.size));
}

/** Only read the disposable derivative. Reject replaced links and unbounded files. */
async function readRecord(path: string, binding: string) {
	const file = await open(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	).catch(() => null);
	if (!file) return null;
	try {
		const info = await file.stat();
		if (!info.isFile() || !validLength(info.size)) return null;
		const record = Buffer.alloc(info.size);
		if ((await file.read(record)).bytesRead !== record.length) return null;
		const bytes = record.subarray(digestBytes);
		return checksum(binding, bytes).equals(record.subarray(0, digestBytes)) ? bytes : null;
	} catch {
		// An unreadable preview must never prevent access to a saved original.
		return null;
	} finally {
		await file.close().catch(() => {});
	}
}

export const readPoster = (directory: string, row: Video) =>
	readRecord(join(directory, posterName(row)), posterRevision(row));

/** The installation write lock serializes captures, publication, removal and startup. */
export async function publishPoster(directory: string, row: Video, bytes: Buffer) {
	if (await readPoster(directory, row)) return false;
	const path = join(directory, posterName(row));
	const part = `${path}.part`;
	try {
		await writeFile(part, Buffer.concat([checksum(posterRevision(row), bytes), bytes]), {
			flag: "wx",
			mode: 0o600,
		});
		await rename(part, path);
		return true;
	} finally {
		await rm(part, { force: true });
	}
}

// Pair posters are immutable even if a damaged record no longer decodes.
// The caller holds the installation lock through the last check and link.
export function pairPosterRecord(directory: string, id: string, revision: string) {
	const path = join(directory, pairPosterName(revision));
	const binding = JSON.stringify(["pair-poster-v1", id, 1, revision]);
	const occupied = () => !!lstatSync(path, { throwIfNoEntry: false });
	return {
		occupied,
		read: () => readRecord(path, binding),
		async publish(bytes: Buffer, current: () => boolean) {
			const part = `${path}.part`;
			const file = await open(part, "wx", 0o600);
			let owned = true;
			try {
				const written = await file
					.writeFile(Buffer.concat([checksum(binding, bytes), bytes]))
					.then(() => file.stat({ bigint: true }))
					.catch((error: unknown) => closeAfterFailure(file, error));
				await file.close();
				const stat = lstatSync(part, { bigint: true, throwIfNoEntry: false });
				owned = !!stat?.isFile() && sameIdentity(written, stat);
				if (!owned) throw Error("The poster scratch file changed.");
				if (!current()) return null;
				try {
					linkSync(part, path);
					return true;
				} catch (error) {
					if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
					throw error;
				}
			} finally {
				if (owned) await rm(part, { force: true });
			}
		},
	};
}
