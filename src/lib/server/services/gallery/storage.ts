import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, lstat, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { type SQL, sql } from "drizzle-orm";
import { type SetPosition, setPositions } from "../../../shared/gallery/kling-image-set";
import { deleteSetMembers, gallerySetStore, setMembers } from "../../db/gallery-set";
import { currentCredential } from "../../db/image-job-store";
import type { Installation } from "../../db/installation";
import { checkMember, imageSetAttempt, memberName, memberPaths, setFilename } from "./image-set";
import type { verifyImage } from "./verify-image";

/** A publication either saved the result or lost its claim to Remove, a new key or restart. */
export type Publication = "saved" | "fenced";

type Update = (statement: SQL) => Promise<unknown>;
type ImageInfo = Awaited<ReturnType<typeof verifyImage>>;
type Row = Omit<ImageInfo, "mime"> & {
	mime: ImageInfo["mime"] | "video/mp4";
	duration: number | null;
	file_identity: string | null;
	set_attempt: string | null;
	job_id: string;
	state: "saved" | "deleting" | "unavailable";
	size: number;
	digest: string;
	saved_at: number;
};
type Connection = Parameters<Parameters<Installation["use"]>[0]>[0];
type Write = Parameters<Parameters<Connection["transaction"]>[0]>[0];
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const filename = (id: string) => `gallery-${hash(id)}`;
const rowQuery = (id: string) => sql`SELECT * FROM gallery_image WHERE job_id=${id}`;
const scratchName = /^video-[a-f0-9-]{36}\.part$/;
/** Log only the scratch file name; the next startup retries it. */
export const unremovedScratch = (name: string) =>
	console.error(`Unable to remove leftover video scratch ${name}.`);
const absent = (error: unknown) =>
	error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ELOOP");

const identity = (s: { dev: bigint; ino: bigint; ctimeNs: bigint }) =>
	[s.dev, s.ino, s.ctimeNs].join("/");

async function matchesSavedBytes(handle: FileHandle, row: Row) {
	const digest = createHash("sha256");
	const buffer = Buffer.allocUnsafe(65536);
	let offset = 0;
	while (offset < row.size) {
		const { bytesRead } = await handle.read(
			buffer,
			0,
			Math.min(buffer.length, row.size - offset),
			offset,
		);
		if (!bytesRead) return false;
		digest.update(buffer.subarray(0, bytesRead));
		offset += bytesRead;
	}
	return digest.digest("hex") === row.digest;
}

async function syncDirectory(path: string) {
	const handle = await open(path, "r");
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}

// Clear the claimed attempt and the intent it carried out. Remove's hold, a newer claim or a
// replaced key make this miss, so the attempt publishes nothing.
async function fence(tx: Write, id: string, token: string) {
	return Boolean(
		await tx.get(sql`UPDATE image_job SET save_attempt=NULL, save_due=NULL, save_tries=0
			WHERE id=${id} AND save_attempt=${token} AND save_hold IS NULL AND ${currentCredential} RETURNING id`),
	);
}

export function galleryStorage(installation: Installation) {
	const { directory, use } = installation;
	const sets = gallerySetStore(installation);
	const pathFor = (id: string) => join(directory, filename(id));
	const locked = <T>(work: (tx: Write) => Promise<T>) =>
		use((db) => db.transaction(work, { behavior: "immediate" }));

	const liveUpdate: Update = (statement) => use((db) => db.get(statement));
	async function markUnavailable(update: Update, row: Row) {
		await update(sql`UPDATE gallery_image SET state='unavailable' WHERE job_id=${row.job_id}
			AND state='saved' AND saved_at=${row.saved_at} AND digest=${row.digest} AND file_identity IS ${row.file_identity}`);
	}
	async function checkedVideo(update: Update, row: Row, metadataOnly = false) {
		try {
			const handle = await open(
				pathFor(row.job_id),
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
			let valid = false;
			try {
				const stat = await handle.stat({ bigint: true });
				if (stat.isFile() && stat.size === BigInt(row.size)) {
					const signature = identity(stat);
					valid = signature === row.file_identity;
					if (!valid) {
						// HEAD cannot read payload. GET or Gallery reconciliation can verify changed metadata.
						if (metadataOnly) return null;
						const matches = await matchesSavedBytes(handle, row);
						if (identity(await handle.stat({ bigint: true })) !== signature) {
							throw new Error("The saved video changed during verification.");
						}
						if (matches) {
							valid = Boolean(
								await update(sql`UPDATE gallery_image SET file_identity=${signature} WHERE job_id=${row.job_id}
								AND state='saved' AND saved_at=${row.saved_at} AND digest=${row.digest} AND file_identity IN (${row.file_identity},${signature}) RETURNING 1`),
							);
							if (!valid) return null;
						}
					}
				}
				if (valid) return { handle, size: row.size };
			} finally {
				if (!valid) await handle.close();
			}
		} catch (error) {
			if (!absent(error)) throw error;
		}
		await markUnavailable(update, row);
		return null;
	}
	// Only the row lookup holds the installation connection; the file is opened, read and
	// hashed outside it, as a video is.
	async function imageRow(id: string) {
		const row = await use((db) => db.get<Row>(rowQuery(id)));
		return row?.state === "saved" && row.mime !== "video/mp4" ? row : null;
	}
	async function checkedImage(row: Row, signal?: AbortSignal) {
		try {
			const file = await open(
				pathFor(row.job_id),
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
			try {
				const info = await file.stat();
				if (info.isFile() && info.size === row.size) {
					const bytes = await file.readFile({ signal });
					if (hash(bytes) === row.digest) return bytes;
				}
			} finally {
				await file.close();
			}
		} catch (error) {
			if (!absent(error)) throw error;
		}
		await markUnavailable(liveUpdate, row);
		return null;
	}
	async function checkedSet(
		row: Row,
		position: SetPosition,
		retain: boolean,
		signal?: AbortSignal,
	) {
		const attempt = row.set_attempt;
		if (!attempt) return null;
		const members = await sets.members(row.job_id, attempt);
		let selected: { mime: "image/png"; size: number; bytes: Buffer | null } | undefined;
		const unchanged: (() => Promise<boolean>)[] = [];
		// Check the non-selected file first so hashing it never retains two image buffers.
		const order = position === 1 ? ([2, 1] as const) : setPositions;
		for (const index of order) {
			const member = members[index - 1];
			if (member?.position !== index) break;
			const file = await checkMember(
				join(directory, memberName(row.job_id, attempt, index)),
				member,
				retain && index === position,
				signal,
			);
			if (!file) break;
			unchanged.push(file.unchanged);
			if (index === position)
				selected = { mime: member.mime, size: member.size, bytes: file.bytes };
		}
		if (selected) {
			for (const check of unchanged) {
				if (await check()) continue;
				selected = undefined;
				break;
			}
		}
		signal?.throwIfAborted();
		if (!selected) await sets.unavailable(row.job_id, attempt);
		// Remove or replacement may have committed while file I/O was outside the connection.
		return selected && (await sets.available(row.job_id, attempt)) ? selected : null;
	}
	async function filesPresent(paths: readonly string[], sizes: readonly number[]) {
		for (const [index, path] of paths.entries()) {
			try {
				const stat = await lstat(path, { bigint: true });
				if (!stat.isFile() || stat.size !== BigInt(sizes[index])) return false;
			} catch (error) {
				if (!absent(error)) throw error;
				return false;
			}
		}
		return true;
	}
	async function entry(update: Update, row: Row) {
		let available = row.state === "saved";
		const members = row.set_attempt ? await sets.members(row.job_id, row.set_attempt) : undefined;
		if (available && row.mime === "video/mp4") {
			const video = await checkedVideo(update, row);
			available = Boolean(video);
			await video?.handle.close();
		} else if (available && row.set_attempt) {
			available =
				members?.length === 2 &&
				(await filesPresent(
					memberPaths(directory, row.job_id, row.set_attempt),
					members.map(({ size }) => size),
				));
			if (!available)
				await update(sql`UPDATE gallery_image SET state='unavailable'
				WHERE job_id=${row.job_id} AND set_attempt=${row.set_attempt} AND state='saved'`);
		} else if (available) {
			try {
				const stat = await lstat(pathFor(row.job_id), { bigint: true });
				available = stat.isFile() && stat.size === BigInt(row.size);
			} catch (error) {
				if (!absent(error)) throw error;
				available = false;
			}
			if (!available) await markUnavailable(update, row);
		}
		return {
			jobId: row.job_id,
			mime: row.mime,
			savedAt: row.saved_at,
			...(row.mime === "video/mp4" && { duration: row.duration }),
			width: row.width,
			height: row.height,
			/** The saved file's bytes, which an image download reserves in the tab. */
			size: row.size,
			...(members && {
				members: members.map(({ position, mime, width, height, size }) => ({
					position,
					mime,
					width,
					height,
					size,
				})),
			}),
			available,
		};
	}
	// The caller reconciles existing clips before publication. If another clip has
	// appeared since then, verify its cached identity without hashing under the write lock.
	async function existingPublication(tx: Write, row: Row | undefined) {
		if (row?.state === "deleting") return false;
		if (row?.state !== "saved") return;
		if (row.set_attempt) return true;
		const update: Update = (statement) => tx.get(statement);
		if (row.mime === "video/mp4") {
			const video = await checkedVideo(update, row, true);
			await video?.handle.close();
			return Boolean(video);
		}
		if ((await entry(update, row)).available) return true;
	}
	async function finishRemoval(tx: Write, row: Row) {
		const id = row.job_id;
		if (row.set_attempt) {
			for (const path of memberPaths(directory, id, row.set_attempt))
				await rm(path, { force: true });
			await deleteSetMembers(tx, id);
		} else {
			await rm(pathFor(id), { force: true });
		}
		await syncDirectory(directory);
		await tx.run(sql`DELETE FROM gallery_image WHERE job_id=${id} AND state='deleting'`);
	}

	return {
		async recover() {
			await locked(async (tx) => {
				const rows = await tx.all<Row>(sql`SELECT * FROM gallery_image`);
				const published = new Set<string>();
				for (const row of rows) {
					if (row.state === "deleting") await finishRemoval(tx, row);
					else if (row.set_attempt) {
						for (const { position } of await setMembers(tx, row.job_id, row.set_attempt))
							published.add(memberName(row.job_id, row.set_attempt, position));
					} else if ((await entry((statement) => tx.get(statement), row)).available)
						published.add(filename(row.job_id));
				}
				for (const file of await readdir(directory, { withFileTypes: true })) {
					if (
						(file.isFile() || file.isSymbolicLink()) &&
						(/^gallery-[a-f0-9]{64}$/.test(file.name) || setFilename.test(file.name)) &&
						!published.has(file.name)
					)
						await rm(join(directory, file.name), { force: true });
					// No attempt survives a restart, so every video scratch file is left over.
					else if (scratchName.test(file.name))
						await rm(join(directory, file.name), { force: true }).catch(() =>
							unremovedScratch(file.name),
						);
				}
				await syncDirectory(directory);
			});
		},
		/** The private scratch path of a claimed video attempt. */
		scratchPath: (token: string) => join(directory, `video-${token}.part`),
		async list() {
			const rows = await use((db) =>
				db.all<Row>(
					sql`SELECT * FROM gallery_image WHERE state != 'deleting' ORDER BY saved_at DESC, job_id`,
				),
			);
			const entries = [];
			for (const row of rows) entries.push(await entry(liveUpdate, row));
			return entries;
		},
		async get(id: string) {
			const row = await use((db) => db.get<Row>(rowQuery(id)));
			return row && row.state !== "deleting" ? entry(liveUpdate, row) : null;
		},
		imageSetAttempt(id: string, token: string) {
			return imageSetAttempt(
				installation,
				id,
				token,
				async (write) => {
					let retired: string | null = null;
					const result = await locked<Publication>(async (tx) => {
						if (!(await fence(tx, id, token))) return "fenced";
						const previous = await tx.get<Row>(rowQuery(id));
						if (previous?.state === "deleting") return "fenced";
						if (previous?.state === "saved") return "saved";
						retired = previous?.set_attempt ?? null;
						await write(tx);
						return "saved";
					}).catch(async (error): Promise<Publication> => {
						// A lost commit reply can still publish the exact replacement and retire its predecessor.
						if (await sets.published(id, token).catch(() => false)) return "saved";
						throw error;
					});
					if (retired && retired !== token) {
						for (const path of memberPaths(directory, id, retired))
							await rm(path, { force: true }).catch(() => {});
					}
					return result;
				},
				() => syncDirectory(directory),
			);
		},
		publish(id: string, token: string, bytes: Buffer, info: ImageInfo) {
			return locked(async (tx): Promise<Publication> => {
				if (!(await fence(tx, id, token))) return "fenced";
				const existing = await existingPublication(tx, await tx.get<Row>(rowQuery(id)));
				if (existing !== undefined) return existing ? "saved" : "fenced";
				const path = pathFor(id);
				// The write transaction excludes another publisher and the startup sweep.
				// Clear a partial write from an interrupted Save before reusing this name.
				await rm(path, { force: true });
				const file = await open(path, "wx", 0o600);
				try {
					try {
						await file.writeFile(bytes);
						await file.sync();
					} finally {
						await file.close();
					}
					await syncDirectory(directory);
					await tx.run(sql`INSERT OR REPLACE INTO gallery_image
						(job_id,state,mime,width,height,size,digest,saved_at) VALUES
						(${id},'saved',${info.mime},${info.width},${info.height},${bytes.length},${hash(bytes)},${Date.now()})`);
					return "saved";
				} catch (error) {
					await rm(path, { force: true });
					throw error;
				}
			});
		},
		publishVideo(
			id: string,
			scratch: string,
			token: string,
			info: { duration: number; width: number; height: number; size: number; digest: string },
		) {
			return locked(async (tx): Promise<Publication> => {
				if (!(await fence(tx, id, token))) return "fenced";
				const existing = await existingPublication(tx, await tx.get<Row>(rowQuery(id)));
				if (existing !== undefined) return existing ? "saved" : "fenced";
				const path = pathFor(id);
				await rename(scratch, path);
				try {
					const signature = identity(await lstat(path, { bigint: true }));
					await syncDirectory(directory);
					await tx.run(sql`INSERT OR REPLACE INTO gallery_image
						(job_id,state,mime,width,height,size,digest,saved_at,duration,file_identity)
						VALUES (${id},'saved','video/mp4',${info.width},${info.height},${info.size},${info.digest},${Date.now()},${info.duration},${signature})`);
					return "saved";
				} catch (error) {
					await rm(path, { force: true });
					throw error;
				}
			});
		},
		async openVideo(id: string, metadataOnly = false) {
			const row = await use((db) => db.get<Row>(rowQuery(id)));
			return row?.state === "saved" && row.mime === "video/mp4"
				? checkedVideo(liveUpdate, row, metadataOnly)
				: null;
		},
		/**
		 * A saved image's bytes after its digest check, or null once it is unavailable. An abort of
		 * `signal` stops the file read and rejects; the image stays available.
		 */
		async read(id: string, signal?: AbortSignal, position?: SetPosition) {
			const row = await imageRow(id);
			if (row?.set_attempt) {
				const result = await checkedSet(row, position ?? 1, true, signal);
				return result?.bytes ? { mime: result.mime, bytes: result.bytes } : null;
			}
			if (position !== undefined) return null;
			const bytes = row && (await checkedImage(row, signal));
			return row && bytes ? { mime: row.mime as ImageInfo["mime"], bytes } : null;
		},
		/** A saved image's type and size. For an image set, verify both members without retaining bytes. */
		async headImage(
			id: string,
			withReadSlot: (work: () => ReturnType<typeof checkedSet>) => ReturnType<typeof checkedSet>,
			signal?: AbortSignal,
			position?: SetPosition,
		) {
			const row = await imageRow(id);
			if (!row) return null;
			if (row.set_attempt) {
				const result = await withReadSlot(() => checkedSet(row, position ?? 1, false, signal));
				return result && { mime: result.mime, size: result.size };
			}
			if (position !== undefined) return null;
			try {
				const stat = await lstat(pathFor(id), { bigint: true });
				if (stat.isFile() && stat.size === BigInt(row.size))
					return { mime: row.mime as ImageInfo["mime"], size: row.size };
			} catch (error) {
				if (!absent(error)) throw error;
			}
			await markUnavailable(liveUpdate, row);
			return null;
		},
		async remove(id: string) {
			// Commit deletion intent before unlink. Recovery completes either remaining step.
			// The hold keeps automatic Save from restoring the item; it fences any active attempt.
			await locked(async (tx) => {
				await tx.run(sql`UPDATE image_job SET save_hold='removed', save_due=NULL, save_attempt=NULL
					WHERE id=${id}`);
				await tx.run(sql`UPDATE gallery_image SET state='deleting' WHERE job_id=${id}`);
			});
			return locked(async (tx) => {
				const row = await tx.get<Row>(rowQuery(id));
				if (row?.state !== "deleting") return false;
				await finishRemoval(tx, row);
				return true;
			});
		},
	};
}
