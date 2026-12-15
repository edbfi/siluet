import { link, lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { layerFileName, mediaFileName } from "../../../shared/gallery/file-name";
import type { SetPosition } from "../../../shared/gallery/image-set";
import { largestImageBytes } from "../../../shared/gallery/limits";
import { stagingWriters } from "../../db/gallery-staging";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { closeAfterFailure, diskFull, reserveDisk } from "../media-staging/disk-space";
import { videoByteLimit } from "../video-media/limits";
import { type CaptureRef, capturedSource } from "./captured-original";
import { checkMember, type FileIdentity } from "./file-integrity";
import { createSlots } from "./slots";
import { type galleryStorage, syncDirectory } from "./storage";

export class ExportLinkRefused extends Error {}

const partial =
	/^\.siluet-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.part$/;
async function exportSource(
	installation: RuntimeInstallation,
	storage: ReturnType<typeof galleryStorage>,
	id: string,
	signal: AbortSignal,
	position?: SetPosition | CaptureRef,
) {
	if (typeof position === "object") {
		const source = await capturedSource(installation, id, position, signal);
		return (
			source && {
				...source,
				limit: source.size,
				publish: (_identity: FileIdentity, commit: () => Promise<string>) => source.publish(commit),
			}
		);
	}
	const source = await storage.exportSource(id, signal, position);
	if (!source) return null;
	return {
		...source,
		limit: source.mime === "video/mp4" ? videoByteLimit : largestImageBytes,
		name: source.positioned
			? layerFileName(id, source.mime, position ?? 1)
			: mediaFileName(id, source.mime, position, source.series),
	};
}

async function privateFolder(path: string) {
	const info = await lstat(path);
	return info.isDirectory() && info.uid === process.getuid?.() && !(info.mode & 0o077);
}

async function removePartial(entry: ReturnType<typeof runtimeEntry>) {
	const partial = entry.exportCleanup;
	if (!partial) return;
	try {
		await unlink(partial.path);
	} catch (error) {
		if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
	}
	partial.release();
	entry.exportCleanup = undefined;
}

/** Only the copy can outlive an export, while its unpublished partial awaits cleanup. */
function reserveExport(
	installation: RuntimeInstallation,
	folder: string,
	size: number,
	writers: { attempt: string; bytes: number }[],
) {
	const entry = runtimeEntry(installation);
	const reserve = (bytes: number) => reserveDisk(installation, folder, bytes);
	const video = entry.captureOnly ? undefined : reserve(videoByteLimit);
	const images = new Map<string, ReturnType<typeof reserveDisk>>();
	function release() {
		video?.release();
		for (const image of images.values()) image.release();
	}
	function reserveImage(attempt: string, bytes: number) {
		images.set(attempt, reserve(bytes));
	}
	try {
		for (const { attempt, bytes } of writers)
			if (!entry.captureWriters.has(attempt)) reserveImage(attempt, bytes);
		const disk = reserve(size);
		entry.exportWriters = {
			reserveImage,
			releaseImage(attempt) {
				images.get(attempt)?.release();
				images.delete(attempt);
			},
			// A previous clip may have consumed space. Re-sample without adding a second slot.
			checkVideo: () => video?.grow(videoByteLimit),
		};
		return {
			disk,
			[Symbol.dispose]() {
				entry.exportWriters = undefined;
				release();
			},
		};
	} catch (error) {
		release();
		throw error;
	}
}

async function copy(
	installation: RuntimeInstallation,
	source: NonNullable<Awaited<ReturnType<typeof exportSource>>>,
	folder: string,
	signal: AbortSignal,
	disk: ReturnType<typeof reserveDisk>,
) {
	const nonce = crypto.randomUUID();
	const temp = join(folder, `.siluet-${nonce}.part`);
	const target = join(folder, source.name.replace(".", `-${nonce}.`));
	const entry = runtimeEntry(installation);
	const file = await open(temp, "wx", 0o600).catch((error) => {
		disk.release();
		throw error;
	});
	let published = false;
	try {
		let identity: FileIdentity | undefined;
		try {
			const valid = await checkMember(source.path, source, source.limit, false, signal, {
				async write(chunk) {
					signal.throwIfAborted();
					await file.writeFile(chunk);
					disk.written(chunk.byteLength);
				},
			});
			if (valid && (await valid.unchanged())) {
				identity = valid.identity;
				await file.sync();
			}
		} catch (error) {
			return await closeAfterFailure(file, error).catch(async (failure: unknown) => {
				if (diskFull(failure) || signal.aborted) throw failure;
				// A source edit can interrupt the copy before it reaches publication.
				if ("recheck" in source && !(await source.recheck())?.available) return null;
				throw failure;
			});
		}
		await file.close();
		if (!identity) {
			await source.unavailable();
			return null;
		}
		// Check the copy itself before publishing it. A hard link adds a name atomically
		// and unlike rename it can never replace an earlier export.
		const checked = await checkMember(temp, source, source.limit, false, signal);
		if (!checked) throw new Error("The export copy failed its integrity check.");
		const commit = async () => {
			if (!(await checked.unchanged())) throw new Error("The export copy changed.");
			signal.throwIfAborted();
			try {
				await link(temp, target);
			} catch (error) {
				// EPERM can also mean the folder policy forbids this hard link.
				if (
					error instanceof Error &&
					"code" in error &&
					(error.code === "EPERM" || error.code === "ENOTSUP" || error.code === "EOPNOTSUPP")
				)
					throw new ExportLinkRefused();
				throw error;
			}
			published = true;
			disk.release();
			return target;
		};
		const path = await source.publish(identity, commit);
		if (!path) return null;
		// Publication transfers ownership. Never unlink the public name, even if a
		// directory sync fails: the creator may already have replaced the file.
		try {
			await syncDirectory(folder);
			await syncDirectory(dirname(folder));
			return { path };
		} catch {
			return { path, syncUnconfirmed: true };
		}
	} finally {
		if (published) {
			// This is another name for an owned export. Recovery sweeps leftover names.
			await unlink(temp).catch(() => {});
		} else {
			entry.exportCleanup = { path: temp, release: disk.release };
			await removePartial(entry).catch(() => {});
		}
	}
}

export function originalExports(
	installation: RuntimeInstallation,
	storage: ReturnType<typeof galleryStorage>,
) {
	const folder = join(installation.directory, "exports");
	const slots = createSlots(1);
	return {
		async recover() {
			try {
				if (!(await privateFolder(folder))) return;
			} catch (error) {
				if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
				throw error;
			}
			await removePartial(runtimeEntry(installation));
			for (const file of await readdir(folder, { withFileTypes: true }))
				if (file.isFile() && partial.test(file.name)) await unlink(join(folder, file.name));
		},
		exportOriginal(id: string, request: AbortSignal, position?: SetPosition | CaptureRef) {
			const entry = runtimeEntry(installation);
			const signal = AbortSignal.any([request, entry.closing.signal]);
			return slots.run(signal, async () => {
				if (entry.exporting) throw new Error("An export is already in progress.");
				const done = Promise.withResolvers<void>();
				entry.exporting = { settled: done.promise };
				try {
					const source = await exportSource(installation, storage, id, signal, position);
					if (!source) return null;
					await mkdir(folder, { mode: 0o700, recursive: true });
					if (!(await privateFolder(folder)))
						throw new Error("The exports directory must be private.");
					await removePartial(entry);
					// Give the last export's waiters their admission scan outside the DB queue.
					await entry.saveRecheck;
					// Keep the snapshot and reservations in claimStaged's connection queue.
					using space = await installation.use(async (db) => {
						const writers = await stagingWriters(db);
						signal.throwIfAborted();
						return reserveExport(installation, folder, source.size, writers);
					});
					return await copy(installation, source, folder, signal, space.disk);
				} finally {
					entry.exporting = undefined;
					done.resolve();
				}
			});
		},
	};
}
