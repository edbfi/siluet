import { statfsSync } from "node:fs";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";

export const freeSpaceFloor = 512n * 1024n * 1024n;
export const scratchFullMessage =
	"Local scratch full. Remove a staged file, wait for idle expiry, or leave the line on a waiting job in Jobs.";

export class ScratchFull extends Error {
	constructor() {
		super(scratchFullMessage);
		this.name = "ScratchFull";
	}
}

export function diskFull(error: unknown) {
	return (
		error instanceof ScratchFull ||
		(error instanceof Error &&
			"code" in error &&
			(error.code === "ENOSPC" || error.code === "EDQUOT"))
	);
}

/** Preserve the original failure unless closing the file reveals a disk shortage. */
export async function closeAfterFailure(
	file: { close(): Promise<void> },
	error: unknown,
): Promise<never> {
	await file.close().catch((closing: unknown) => {
		if (diskFull(closing)) throw closing;
	});
	throw error;
}

function freeBytes(directory: string) {
	const { bavail, bsize } = statfsSync(directory, { bigint: true });
	return bavail * bsize;
}

/**
 * Reserve before opening or growing a file. Only unwritten bytes compete with
 * bavail. The caller still owns its logical budget until cleanup or publication.
 */
export function reserveDisk(
	installation: RuntimeInstallation,
	directory: string,
	limit: number,
	{
		initial = limit,
		readFreeBytes = freeBytes,
	}: { initial?: number; readFreeBytes?: (directory: string) => bigint } = {},
) {
	if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Invalid size.");
	const entry = runtimeEntry(installation);
	let reserved = 0;
	let written = 0;
	let closed = false;
	function grow(total: number) {
		if (closed) throw new Error("Disk reservation is closed.");
		entry.closing.signal.throwIfAborted();
		if (!Number.isSafeInteger(total) || total < reserved || total > limit)
			throw new RangeError("Invalid size.");
		const extra = BigInt(total - reserved);
		// Sample and claim in one synchronous turn across all pools on this installation.
		if (readFreeBytes(directory) - entry.pendingDisk - extra < freeSpaceFloor)
			throw new ScratchFull();
		entry.pendingDisk += extra;
		reserved = total;
	}
	function release() {
		if (closed) return;
		closed = true;
		entry.pendingDisk -= BigInt(reserved - written);
		if (reserved > written) entry.onDiskRelease?.();
	}
	grow(initial);
	return {
		grow,
		written(bytes: number) {
			if (closed || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > reserved - written)
				throw new RangeError("Invalid write.");
			entry.pendingDisk -= BigInt(bytes);
			written += bytes;
		},
		release,
		[Symbol.dispose]: release,
	};
}
