import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import type { Disk } from "./disk";

/** Enough to tell what type a file has. */
export const headBytes = 1024;
/** Set aside at a time for a file whose size nobody has said. */
const stepBytes = 32 * 1024 * 1024;
const stallMs = 60_000;

export class FileError extends Error {
	constructor(readonly reason: "too-large" | "incomplete" | "empty" | "stalled") {
		super(`The file could not be written (${reason}).`);
	}
}

/** The size and SHA-256 of a file, which is read in parts because it can be very large. */
export async function hashFile(path: string, signal: AbortSignal) {
	const hash = createHash("sha256");
	let size = 0;
	for await (const part of createReadStream(path, { signal })) {
		hash.update(part);
		size += part.length;
	}
	return { size, sha256: hash.digest("hex") };
}

/**
 * Write a stream to a private file at `path`, which must not exist, and flush it. Nothing is left
 * behind when it fails.
 */
export async function writeFile(
	source: ReadableStream<Uint8Array>,
	path: string,
	{
		limit,
		size,
		disk,
		signal,
	}: { limit: number; size: number | null; disk: Disk; signal: AbortSignal },
) {
	const reader = source.getReader();
	const stop = new AbortController();
	const forward = () => stop.abort(signal.reason);
	signal.addEventListener("abort", forward, { once: true });
	if (signal.aborted) forward();
	const stopped = new Promise<never>((_, reject) => {
		const fail = () => reject(stop.signal.reason);
		if (stop.signal.aborted) fail();
		else stop.signal.addEventListener("abort", fail, { once: true });
	});
	stopped.catch(() => {});
	let timer: ReturnType<typeof setTimeout> | undefined;
	const read = () => {
		clearTimeout(timer);
		timer = setTimeout(() => stop.abort(new FileError("stalled")), stallMs);
		return Promise.race([reader.read(), stopped]);
	};

	let created = false;
	let reserved = 0;
	const reservations: ReturnType<Disk["reserve"]>[] = [];
	const reserve = (bytes: number) => {
		reservations.push(disk.reserve(bytes));
		reserved += bytes;
	};
	try {
		if (size !== null && size > limit) throw new FileError("too-large");
		reserve(size ?? stepBytes);
		const file = await open(path, "wx", 0o600);
		created = true;
		try {
			const hash = createHash("sha256");
			const head = Buffer.alloc(headBytes);
			let total = 0;
			for (;;) {
				const { done, value } = await read();
				if (done) break;
				if (total + value.byteLength > limit) throw new FileError("too-large");
				if (total + value.byteLength > reserved) {
					if (size !== null) throw new FileError("incomplete");
					reserve(Math.max(stepBytes, value.byteLength));
				}
				if (total < headBytes) head.set(value.subarray(0, headBytes - total), total);
				hash.update(value);
				let offset = 0;
				while (offset < value.byteLength) {
					const { bytesWritten } = await file.write(value, offset);
					offset += bytesWritten;
				}
				total += value.byteLength;
				reservations.at(-1)?.written(value.byteLength);
			}
			if (size !== null && total !== size) throw new FileError("incomplete");
			if (!total) throw new FileError("empty");
			await file.sync();
			return {
				size: total,
				sha256: hash.digest("hex"),
				head: head.subarray(0, Math.min(total, headBytes)),
			};
		} finally {
			await file.close();
		}
	} catch (error) {
		void reader.cancel().catch(() => {});
		if (created) await rm(path, { force: true });
		throw error;
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", forward);
		for (const reservation of reservations) reservation.release();
	}
}
