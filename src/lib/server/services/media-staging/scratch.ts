import { statfsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
	isRuntimeInstallation,
	type RuntimeInstallation,
	runtimeEntry,
} from "../../db/runtime-installation";

export const scratchPoolBytes = 128 * 1024 * 1024;
export const streamedPoolBytes = 256 * 1024 * 1024;
const freeSpaceFloor = 512n * 1024n * 1024n;
export const scratchFullMessage =
	"Local scratch full. Remove a staged file, wait for idle expiry, or leave the line on a waiting job in Jobs.";

export class ScratchFull extends Error {
	constructor() {
		super(scratchFullMessage);
		this.name = "ScratchFull";
	}
}

export type ScratchReservation = {
	/** Shrink the reservation to the bytes actually written. */
	commit(actual: number): void;
	/** Return the space after its file is gone. Repeated calls are ignored. */
	release(): void;
};
export type ScratchScope = {
	readonly directory: string;
	reserve(upperBound: number): ScratchReservation;
};

/** Retry transient unlinks and keep any remaining files charged until a sweep removes them. */
export function scratchRemovals(
	removeFile = (path: string) => rm(path, { force: true }),
	retryDelays: readonly number[] = [50, 250, 1000],
) {
	const leftovers = new Map<string, ScratchReservation>();
	async function unlink(path: string, reservation: ScratchReservation, delays = retryDelays) {
		for (const delay of [0, ...delays]) {
			if (delay) await Bun.sleep(delay);
			try {
				await removeFile(path);
				leftovers.delete(path);
				reservation.release();
				return;
			} catch {
				// Retry a transient removal failure such as EIO.
			}
		}
		leftovers.set(path, reservation);
	}
	return {
		unlink,
		async sweep() {
			for (const [path, reservation] of leftovers) await unlink(path, reservation, []);
		},
	};
}

function scratchBudget(bytes: number, checkFreeSpace?: (pending: number) => void) {
	let used = 0;
	let pending = 0;
	function reserve(upperBound: number): ScratchReservation {
		if (!Number.isSafeInteger(upperBound) || upperBound < 1) throw new RangeError("Invalid size.");
		if (used + upperBound > bytes) throw new ScratchFull();
		checkFreeSpace?.(pending + upperBound);
		used += upperBound;
		pending += upperBound;
		let held = upperBound;
		let unwritten = upperBound;
		return {
			commit(actual) {
				if (!Number.isSafeInteger(actual) || actual < 0 || actual > held)
					throw new RangeError("Invalid size.");
				pending -= unwritten;
				unwritten = 0;
				used -= held - actual;
				held = actual;
			},
			release() {
				pending -= unwritten;
				unwritten = 0;
				used -= held;
				held = 0;
			},
		};
	}
	return {
		reserve,
		get used() {
			return used;
		},
		get pending() {
			return pending;
		},
	};
}

function freeBytes(directory: string) {
	const { bavail, bsize } = statfsSync(directory, { bigint: true });
	return bavail * bsize;
}

/** Sample the same volume before charging another private writer. */
export function hasDiskSpace(directory: string, pending: number, read = freeBytes) {
	return read(directory) - BigInt(pending) >= freeSpaceFloor;
}

/** Buffered files and streamed A/V have private budgets under one reclaimed scratch tree. */
export function createScratchPool(
	installation: RuntimeInstallation,
	{
		bytes = scratchPoolBytes,
		streamedBytes = streamedPoolBytes,
		readFreeBytes = freeBytes,
		retryDelays = [50, 250, 1000],
		removeTree = (path: string) => rm(path, { recursive: true, force: true }),
	}: {
		bytes?: number;
		streamedBytes?: number;
		readFreeBytes?: (directory: string) => bigint;
		retryDelays?: readonly number[];
		removeTree?: (path: string) => Promise<void>;
	} = {},
) {
	const root = join(installation.directory, "scratch");
	const buffered = scratchBudget(bytes);
	const streamed = scratchBudget(streamedBytes, (pending) => {
		// Sample the volume and claim space in the same turn. Pending writes are
		// counted at their full bound until committed; committed files are on disk.
		if (
			!hasDiskSpace(
				root,
				pending + buffered.pending + (runtimeEntry(installation).exporting?.bytes ?? 0),
				readFreeBytes,
			)
		)
			throw new ScratchFull();
	});
	let reclaimed = false;
	async function directoryFor(kind: string) {
		if (!reclaimed) throw new Error("Reclaim scratch before use.");
		const directory = join(root, kind);
		await mkdir(directory, { recursive: true, mode: 0o700 });
		return directory;
	}
	return {
		get used() {
			return buffered.used + streamed.used;
		},
		/**
		 * Delete leftovers from an earlier process. Only a runtime that holds the process
		 * registry entry and Turso's lock may do this, before any scope is used.
		 */
		async reclaim() {
			if (!isRuntimeInstallation(installation))
				throw new Error("Scratch reclaim requires the runtime installation lock.");
			if (reclaimed) throw new Error("Scratch is already in use.");
			// Retry a transient removal failure such as EIO, then report it.
			let failure: unknown;
			for (const delay of [0, ...retryDelays]) {
				if (delay) await Bun.sleep(delay);
				try {
					await removeTree(root);
					failure = undefined;
					break;
				} catch (error) {
					failure = error;
				}
			}
			if (failure)
				throw new Error(
					"Unable to clear Siluet's scratch directory from an earlier run. Close any program using files in its data directory's scratch folder, then start Siluet again.",
					{ cause: failure },
				);
			await mkdir(root, { mode: 0o700 });
			runtimeEntry(installation).pendingScratch = () => buffered.pending + streamed.pending;
			reclaimed = true;
		},
		async scope(kind: string): Promise<ScratchScope> {
			if (!/^[a-z]+$/.test(kind) || kind === "source" || kind === "av")
				throw new Error("Invalid scratch kind.");
			return { directory: await directoryFor(kind), reserve: buffered.reserve };
		},
		async streamed(): Promise<ScratchScope & { sourceDirectory: string }> {
			const [sourceDirectory, directory] = await Promise.all([
				directoryFor("source"),
				directoryFor("av"),
			]);
			return { sourceDirectory, directory, reserve: streamed.reserve };
		},
	};
}
export type ScratchPool = ReturnType<typeof createScratchPool>;
