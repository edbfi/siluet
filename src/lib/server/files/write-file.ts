import { createHash } from "node:crypto";
import { open, rm } from "node:fs/promises";
import { createEncrypter, encryptedSize } from "../crypto/stream";
import type { Disk } from "./disk";

/** Enough to tell what type a file has. */
export const headBytes = 1024;
/** Set aside at a time for a file whose size nobody has said. */
const stepBytes = 32 * 1024 * 1024;
export const stallMs = 60_000;

export class FileError extends Error {
	constructor(readonly reason: "too-large" | "incomplete" | "empty" | "stalled") {
		super(`The file could not be written (${reason}).`);
	}
}

/**
 * Encrypt a stream to a file at `path`, which must not exist, and flush it. Nothing is left behind
 * when it fails. `limit`, `size` and the answer are about the bytes of the stream.
 */
export async function writeFile(
	source: ReadableStream<Uint8Array>,
	path: string,
	{
		limit,
		size,
		disk,
		seal,
		signal,
	}: {
		limit: number;
		size: number | null;
		disk: Disk;
		/** The key, and what the file is bound to. */
		seal: { key: Uint8Array<ArrayBuffer>; associated: Uint8Array<ArrayBuffer> };
		signal: AbortSignal;
	},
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
	const read = async () => {
		timer = setTimeout(() => stop.abort(new FileError("stalled")), stallMs);
		const part = await Promise.race([reader.read(), stopped]);
		clearTimeout(timer);
		// Bytes that were ready win the race, also after a stop.
		stop.signal.throwIfAborted();
		return part;
	};

	let created = false;
	let reserved = 0;
	const reservations: ReturnType<Disk["reserve"]>[] = [];
	const reserve = (bytes: number) => {
		reservations.push(disk.reserve(bytes));
		reserved += bytes;
	};
	try {
		stop.signal.throwIfAborted();
		if (size !== null && size > limit) throw new FileError("too-large");
		reserve(size === null ? stepBytes : encryptedSize(size));
		const file = await open(path, "wx", 0o600);
		created = true;
		try {
			const encrypter = await createEncrypter(seal.key, seal.associated, async (bytes) => {
				stop.signal.throwIfAborted();
				for (let offset = 0; offset < bytes.byteLength; )
					offset += (await file.write(bytes, offset)).bytesWritten;
				let rest = bytes.byteLength;
				for (const reservation of reservations) rest = reservation.written(rest);
			});
			const hash = createHash("sha256");
			const head = Buffer.alloc(headBytes);
			let total = 0;
			for (;;) {
				const { done, value } = await read();
				if (done) break;
				if (total + value.byteLength > limit) throw new FileError("too-large");
				if (size !== null && total + value.byteLength > size) throw new FileError("incomplete");
				const needed = encryptedSize(total + value.byteLength) - reserved;
				if (needed > 0) reserve(Math.max(stepBytes, needed));
				if (total < headBytes) head.set(value.subarray(0, headBytes - total), total);
				hash.update(value);
				await encrypter.add(value);
				total += value.byteLength;
			}
			if (size !== null && total !== size) throw new FileError("incomplete");
			if (!total) throw new FileError("empty");
			await encrypter.end();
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
