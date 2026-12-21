import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { byteRange } from "../../../shared/media/range";
import { mediaHeaders } from "../../http/security-headers";
export type VideoGuard = {
	leave?: () => void;
	signal: AbortSignal;
	enabled: () => boolean;
	release: (last: boolean, enqueue: () => void) => Promise<void>;
	reinspect?: (mismatch: boolean) => Promise<void>;
};
export async function videoResponse(
	request: Request,
	url: URL,
	video: { handle: FileHandle; size: number; digest: string; guard?: VideoGuard },
	filename: string,
	guard = video.guard,
) {
	const { handle, size, digest } = video;
	const download = url.searchParams.get("download") === "1";
	const headers = new Headers({
		"Content-Type": "video/mp4",
		...mediaHeaders("video"),
		"Accept-Ranges": "bytes",
		"Content-Disposition": download ? `attachment; filename="${filename}"` : "inline",
	});
	if (request.method === "HEAD") {
		headers.set("Content-Length", String(size));
		try {
			await handle.close();
		} finally {
			guard?.leave?.();
		}
		guard?.signal.throwIfAborted();
		return new Response(null, { headers });
	}
	const range = request.headers.has("if-range")
		? null
		: byteRange(request.headers.get("range"), size);
	if (range === "unsatisfiable") {
		try {
			await handle.close();
		} finally {
			guard?.leave?.();
		}
		guard?.signal.throwIfAborted();
		headers.set("Content-Range", `bytes */${size}`);
		headers.set("Content-Length", "0");
		return new Response(null, { status: 416, headers });
	}
	const [start, end] = range ?? [0, size - 1];
	// Like image GET, declare the body size for the tab even when Bun sends it chunked.
	headers.set("X-Siluet-Length", String(end - start + 1));
	if (range) {
		headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
	}
	const hash = download && !range ? createHash("sha256") : null;
	let offset = start;
	let closed: Promise<void> | undefined;
	let abort: () => void;
	const close = () => {
		guard?.signal.removeEventListener("abort", abort);
		guard?.leave?.();
		closed ??= handle.close();
		return closed;
	};
	const stream = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				if (!guard) return;
				abort = () => {
					controller.error(new Error("Saved file unavailable."));
					void close().catch(() => {});
				};
				if (guard.signal.aborted || !guard.enabled()) return abort();
				guard.signal.addEventListener("abort", abort, { once: true });
			},
			async pull(controller) {
				const check = () => {
					if (closed || (guard && (guard.signal.aborted || !guard.enabled())))
						throw Error("Saved file unavailable.");
				};
				let mismatch = false;
				try {
					check();
					const bytes = new Uint8Array(Math.min(65536, end - offset + 1));
					const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
					check();
					const chunk = bytes.subarray(0, bytesRead);
					hash?.update(chunk);
					offset += bytesRead;
					const last = offset > end;
					// Withhold the last chunk until the attachment digest agrees.
					if (!bytesRead || (hash && last && hash.digest("hex") !== digest)) {
						mismatch = true;
						throw Error("Saved file unavailable.");
					}
					const enqueue = () => {
						check();
						controller.enqueue(chunk);
						if (last) controller.close();
					};
					if (guard) await guard.release(last, enqueue);
					else enqueue();
					if (last) await close();
				} catch {
					await close().catch(() => {});
					await guard?.reinspect?.(mismatch);
					controller.error(new Error("Saved file unavailable."));
				}
			},
			cancel: close,
		},
		guard ? { highWaterMark: 0 } : undefined,
	);
	return new Response(stream, { status: range ? 206 : 200, headers });
}
