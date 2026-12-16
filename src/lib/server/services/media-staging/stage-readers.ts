import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { constants, lstatSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
export class StageError extends Error {}
export class ChangedStage extends StageError {
	constructor() {
		super("Staged file changed.");
	}
}
const openStage = (path: string) =>
	open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

function sameStageFile(current: BigIntStats, identity: BigIntStats) {
	return (
		current.isFile() &&
		current.dev === identity.dev &&
		current.ino === identity.ino &&
		current.ctimeNs === identity.ctimeNs &&
		current.mtimeNs === identity.mtimeNs &&
		current.size === identity.size
	);
}

function pathChanged(error: unknown) {
	return (
		error instanceof Error &&
		"code" in error &&
		["ENOENT", "ELOOP", "ENOTDIR"].includes(String(error.code))
	);
}

/** Check the path itself without following a replacement symlink or yielding before renewal. */
export function stagePathMatches(path: string, identity: BigIntStats) {
	try {
		return sameStageFile(lstatSync(path, { bigint: true }), identity);
	} catch (error) {
		if (pathChanged(error)) return false;
		throw error;
	}
}

// A lease pins the opened inode. Revocation waits for opens already in flight, and
// each reader closes its file only after its own reads and checks settle, before
// the stage returns its disk reservation.
export function stageReaders(
	path: string,
	identity: BigIntStats,
	changed: () => void,
	openFile: (path: string) => Promise<FileHandle> = openStage,
) {
	const controller = new AbortController();
	const handles = new Set<() => Promise<void>>();
	const opening = new Set<Promise<unknown>>();
	const signal = controller.signal;
	async function acquire() {
		signal.throwIfAborted();
		let file: FileHandle;
		try {
			file = await openFile(path);
		} catch (error) {
			if (pathChanged(error)) throw new ChangedStage();
			throw error;
		}
		// Reads and stats in flight on this file. Closing waits for them.
		const active = new Set<Promise<unknown>>();
		const track = <T>(work: Promise<T>) => {
			active.add(work);
			void work.then(
				() => active.delete(work),
				() => active.delete(work),
			);
			return work;
		};
		let closing: Promise<void> | undefined;
		const close = () => {
			closing ??= (async () => {
				// A settled read can start its identity check, so wait until none remain.
				while (active.size) await Promise.allSettled(active);
				await file.close();
			})().finally(() => handles.delete(close));
			return closing;
		};
		handles.add(close);
		async function verify() {
			const current = await track(file.stat({ bigint: true }));
			if (!sameStageFile(current, identity)) throw new ChangedStage();
		}
		try {
			await verify();
			signal.throwIfAborted();
			return {
				close,
				verify,
				read: async (bytes: Uint8Array, offset: number, length: number, position: number) => {
					signal.throwIfAborted();
					if (closing) throw new StageError("Reader closed.");
					const result = await track(file.read(bytes, offset, length, position));
					try {
						await verify();
					} catch (error) {
						if (error instanceof ChangedStage) changed();
						throw error;
					}
					signal.throwIfAborted();
					return result;
				},
			};
		} catch (error) {
			await close().catch(() => {});
			throw error;
		}
	}
	return {
		signal,
		abort: () => controller.abort(),
		open() {
			const pending = acquire();
			opening.add(pending);
			return pending.finally(() => opening.delete(pending));
		},
		/** Abort, then close every reader. Never rejects: a failed close leaves removal to retry. */
		async retire() {
			controller.abort();
			await Promise.allSettled(opening);
			await Promise.allSettled([...handles].map((close) => close()));
		},
	};
}

export const stageChunkBytes = 65_536;

/** One open inode per attempt, read in order. Withhold the final chunk until verified. */
export async function openStageChunks(
	readers: ReturnType<typeof stageReaders>,
	size: number,
	digest: string,
	pace?: () => Promise<void>,
) {
	const file = await readers.open();
	const hash = createHash("sha256");
	let offset = 0;
	return {
		close: file.close,
		verify: file.verify,
		async next(bytes: Uint8Array<ArrayBuffer>) {
			const length = Math.min(bytes.length, size - offset);
			let read = 0;
			while (read < length) {
				await pace?.();
				const { bytesRead } = await file.read(bytes, read, length - read, offset + read);
				if (!bytesRead) throw new ChangedStage();
				read += bytesRead;
			}
			const chunk = bytes.subarray(0, length);
			hash.update(chunk);
			offset += length;
			if (offset === size && hash.digest("hex") !== digest) throw new ChangedStage();
			return chunk;
		},
	};
}

export type StageChunks = Awaited<ReturnType<typeof openStageChunks>>;
