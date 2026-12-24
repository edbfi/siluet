import { linkSync, lstatSync } from "node:fs";
import { link, lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { layerFileName, mediaFileName } from "../../../shared/gallery/file-name";
import type { SetPosition } from "../../../shared/gallery/image-set";
import { largestImageBytes } from "../../../shared/gallery/limits";
import { stagingWriters } from "../../db/gallery-staging";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { closeAfterFailure, diskFull, reserveDisk } from "../media-staging/disk-space";
import { videoByteLimit } from "../video-media/limits";
import { type CaptureRef, capturedSource, captureRef } from "./captured-original";
import { checkMember, type FileIdentity, sameIdentity } from "./file-integrity";
import { type PairRead, pairReader, pairSource, type SeedanceOriginals } from "./pair-delivery";
import { createSlots } from "./slots";
import { type galleryStorage, syncDirectory } from "./storage";

export class ExportLinkRefused extends Error {}

const partial =
	/^\.siluet-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.part$/;
type ExportScope =
	{ storage: ReturnType<typeof galleryStorage>; offlinePair?: PairRead } | SeedanceOriginals;
type ExportMode = "original" | "verified";
async function exportSource(
	installation: RuntimeInstallation,
	scope: ExportScope,
	id: string,
	signal: AbortSignal,
	mode: ExportMode,
	position?: SetPosition | CaptureRef,
) {
	if (typeof position === "object") {
		const seedance = "seedance" in scope;
		const access = seedance ? scope.seedance : scope.offlinePair;
		const source =
			mode === "verified"
				? access &&
					(await pairSource(
						installation,
						id,
						position,
						signal,
						access,
						seedance ? "seedance-verified" : "verified",
						seedance ? scope.lost : undefined,
					))
				: await capturedSource(installation, id, position, signal, scope);
		return (
			source && {
				...source,
				limit: source.size,
				publish: (_identity: FileIdentity, commit: () => Promise<string>) =>
					"pair" in source ? source.publish(commit, true) : source.publish(commit),
			}
		);
	}
	if ("seedance" in scope || mode === "verified") return null;
	const source = await scope.storage.exportSource(id, signal, position);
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
		let destination = false;
		try {
			const valid = await checkMember(source.path, source, source.limit, false, signal, {
				matches: "pair" in source ? source.matches : undefined,
				async write(chunk) {
					signal.throwIfAborted();
					destination = true;
					await file.writeFile(chunk);
					disk.written(chunk.byteLength);
					destination = false;
				},
			});
			if (valid && (await valid.unchanged())) {
				identity = valid.identity;
				destination = true;
				await file.sync();
			}
		} catch (error) {
			return await closeAfterFailure(file, error).catch(async (failure: unknown) => {
				// checkMember already returns null for a missing or invalid source.
				// Keep transient I/O failures retryable even if a pair recheck would defer.
				if (
					diskFull(failure) ||
					signal.aborted ||
					("pair" in source && (destination || (failure instanceof Error && "code" in failure)))
				)
					throw failure;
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
			// Keep the final pair identity checks and link in one turn under the
			// publication lock. Copying, hashing and flushing stay asynchronous.
			if ("pair" in source) {
				const stat = lstatSync(temp, { bigint: true, throwIfNoEntry: false });
				if (!stat?.isFile() || !sameIdentity(checked.identity, stat))
					throw new Error("The export copy changed.");
			} else if (!(await checked.unchanged())) throw new Error("The export copy changed.");
			signal.throwIfAborted();
			try {
				if ("pair" in source) linkSync(temp, target);
				else await link(temp, target);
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

export function originalExports(installation: RuntimeInstallation, scope: ExportScope) {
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
		async exportFile(
			id: string,
			request: AbortSignal,
			mode: ExportMode,
			position?: SetPosition | CaptureRef,
		) {
			const seedance = "seedance" in scope;
			if (seedance && typeof position !== "object") return null;
			if (mode === "verified" && !(seedance ? scope.seedance : scope.offlinePair)?.enabled())
				return null;
			const pinned = typeof position === "object" ? captureRef(id, position, seedance) : position;
			if (typeof id !== "string" || (typeof position === "object" && !pinned)) return null;
			const entry = runtimeEntry(installation);
			using reader = pairReader(
				installation,
				id,
				request,
				(seedance || !!scope.offlinePair) && typeof pinned === "object",
			);
			const { signal } = reader;
			return await slots.run(signal, async () => {
				if (entry.exporting) throw new Error("An export is already in progress.");
				const done = Promise.withResolvers<void>();
				entry.exporting = { settled: done.promise };
				try {
					const source = await exportSource(installation, scope, id, signal, mode, pinned);
					signal.throwIfAborted();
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
					const result = await copy(installation, source, folder, signal, space.disk);
					if (!result) signal.throwIfAborted();
					return result;
				} finally {
					entry.exporting = undefined;
					done.resolve();
				}
			});
		},
	};
}
