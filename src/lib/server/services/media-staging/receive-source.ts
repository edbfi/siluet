import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { join } from "node:path";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { ScratchFull, type ScratchPool, type ScratchReservation, scratchRemovals } from "./scratch";

const refusals = {
	busy: "Another file is being received. Retry after it finishes.",
	"attachment-length": "The body must match its declared byte length.",
	"attached-size": "The attachment exceeds its size limit.",
	cancelled: "File receipt was cancelled.",
	timeout: "File receipt timed out.",
	failed: "The attachment could not be received.",
} as const;

export class SourceReceiveError extends Error {
	constructor(readonly code: keyof typeof refusals) {
		super(refusals[code]);
		this.name = "SourceReceiveError";
	}
}

export type ReceivedSource = {
	readonly path: string;
	readonly identity: BigIntStats;
	readonly file: Pick<FileHandle, "read" | "stat">;
	readonly size: number;
	readonly digest: string;
	readonly signal: AbortSignal;
};
type SourceFile = Pick<FileHandle, "read" | "stat" | "close"> & {
	write(
		bytes: Uint8Array,
		offset: number,
		length: number,
		position: number,
	): Promise<{
		bytesWritten: number;
	}>;
};

function declaredSize(headers: Headers, limit: number) {
	const length = headers.get("content-length");
	if (!length || !/^\d+$/.test(length)) throw new SourceReceiveError("attachment-length");
	const size = Number(length);
	if (!size) throw new SourceReceiveError("attachment-length");
	if (size > limit) throw new SourceReceiveError("attached-size");
	return size;
}

const writeBytes = 1024 * 1024;
// Bun retains completed request chunks between collections (seen on 1.4.5 and 1.5.0). Bound the
// interval by bytes received, independent of the number of network pulls.
const collectAfterBytes = 8 * 1024 * 1024;

async function writeSource(
	file: SourceFile,
	body: ReadableStream<Uint8Array>,
	size: number,
	signal: AbortSignal,
	{
		started,
		idleMs,
		receiveMs,
		monotonic,
	}: {
		started: number;
		idleMs: number;
		receiveMs: number;
		monotonic: () => number;
	},
) {
	const reader = body.getReader();
	const digest = createHash("sha256");
	const deadline = started + receiveMs;
	let idleUntil = started + idleMs;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let timedOut = false;
	const cancel = () => void reader.cancel().catch(() => {});
	const check = () => {
		if (signal.aborted) throw new SourceReceiveError("cancelled");
		if (timedOut || monotonic() >= Math.min(idleUntil, deadline))
			throw new SourceReceiveError("timeout");
	};
	const timeRead = () => {
		clearTimeout(timer);
		timer = setTimeout(
			() => {
				timedOut = true;
				cancel();
			},
			Math.ceil(Math.min(idleUntil, deadline) - monotonic()),
		);
	};
	signal.addEventListener("abort", cancel, { once: true });
	let received = 0;
	let collectedAt = 0;
	try {
		timeRead();
		for (;;) {
			check();
			const chunk = await reader.read();
			check();
			if (chunk.done) {
				if (received !== size) throw new SourceReceiveError("attachment-length");
				return digest.digest("hex");
			}
			const bytes = chunk.value;
			if (!(bytes instanceof Uint8Array) || bytes.byteLength > size - received)
				throw new SourceReceiveError("attachment-length");
			if (!bytes.byteLength) continue;
			idleUntil = monotonic() + idleMs;
			timeRead();
			let offset = 0;
			while (offset < bytes.byteLength) {
				check();
				const { bytesWritten } = await file.write(
					bytes,
					offset,
					Math.min(writeBytes, bytes.byteLength - offset),
					received + offset,
				);
				if (!bytesWritten) throw new SourceReceiveError("failed");
				offset += bytesWritten;
			}
			digest.update(bytes);
			received += bytes.byteLength;
			if (received - collectedAt >= collectAfterBytes) {
				Bun.gc(true);
				collectedAt = received;
			}
		}
	} catch (error) {
		cancel();
		check();
		throw error;
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
}

/** Receive into private scratch. The callback borrows the source until it returns.
 * It releases the receive permit when it acquires the preparation slot, and keeps
 * the file and its reservation while preparing. The signal includes any shutdown.
 */
export async function createSourceReceiver(
	installation: RuntimeInstallation,
	scratch: ScratchPool,
	{
		shutdown,
		removeFile,
		retryDelays,
		idleMs = 30_000,
		receiveMs = 5 * 60_000,
		monotonic = () => performance.now(),
		openSource = (path: string) => open(path, "wx+", 0o600),
	}: {
		shutdown?: AbortSignal;
		removeFile?: (path: string) => Promise<void>;
		retryDelays?: readonly number[];
		idleMs?: number;
		receiveMs?: number;
		monotonic?: () => number;
		openSource?: (path: string) => Promise<SourceFile>;
	} = {},
) {
	const scope = await scratch.streamed();
	const { unlink, sweep } = scratchRemovals(removeFile, retryDelays);
	runtimeEntry(installation).sourceSweeps.push(sweep);
	return async function receive<T>(
		request: Pick<Request, "body" | "headers" | "signal">,
		limit: number,
		use: (source: ReceivedSource, releasePermit: () => void) => Promise<T>,
	): Promise<T> {
		const { body } = request;
		const started = monotonic();
		const permit = Symbol();
		const entry = runtimeEntry(installation);
		const signal = AbortSignal.any(
			shutdown
				? [request.signal, entry.closing.signal, shutdown]
				: [request.signal, entry.closing.signal],
		);
		const releasePermit = () => {
			if (entry.sourceReceive === permit) entry.sourceReceive = undefined;
		};
		let reservation: ScratchReservation | undefined;
		let file: SourceFile | undefined;
		let settled: PromiseWithResolvers<void> | undefined;
		const path = join(scope.sourceDirectory, crypto.randomUUID());
		try {
			if (signal.aborted) throw new SourceReceiveError("cancelled");
			if (!body) throw new SourceReceiveError("attachment-length");
			const size = declaredSize(request.headers, limit);
			if (entry.sourceReceive) throw new SourceReceiveError("busy");
			entry.sourceReceive = permit;
			settled = Promise.withResolvers<void>();
			entry.sourceReceives.add(settled.promise);
			let digest: string;
			let identity: BigIntStats;
			try {
				await sweep();
				signal.throwIfAborted();
				reservation = scope.reserve(size);
				file = await openSource(path);
				digest = await writeSource(file, body, size, signal, {
					started,
					idleMs,
					receiveMs,
					monotonic,
				});
				identity = await file.stat({ bigint: true });
			} catch (error) {
				if (signal.aborted) throw new SourceReceiveError("cancelled");
				if (error instanceof SourceReceiveError || error instanceof ScratchFull) throw error;
				if (error instanceof Error && "code" in error && error.code === "ENOSPC")
					throw new ScratchFull();
				throw new SourceReceiveError("failed");
			}
			if (signal.aborted) throw new SourceReceiveError("cancelled");
			reservation.commit(size);
			return await use({ path, file, identity, size, digest, signal }, releasePermit);
		} finally {
			// A refused request can still own an unread body. Cancellation must not
			// delay release when the peer has stopped sending.
			if (body && !body.locked) void body.cancel().catch(() => {});
			try {
				if (file && reservation) {
					// The callback may have published a stage. Cleanup must preserve its
					// outcome and return the reservation only once the source is gone.
					await file.close().catch(() => {});
					await unlink(path, reservation);
				} else reservation?.release();
			} finally {
				releasePermit();
				if (settled) {
					entry.sourceReceives.delete(settled.promise);
					settled.resolve();
				}
			}
		}
	};
}
