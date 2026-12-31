import { shownAs } from "../../core/media";
import { mediaHeaders } from "../http/security-headers";
import { byteRange } from "./range";

export type MediaFile = {
	name: string;
	type: string;
	size: number;
	/** An open file, which the reply closes. */
	handle: {
		read(
			buffer: Uint8Array,
			offset: number,
			length: number,
			position: number,
		): Promise<{ bytesRead: number }>;
		close(): Promise<void>;
	};
};

/** A ranged reply holds at most this much. The player asks again for more. */
export const maxRangeBytes = 2 * 1024 * 1024;
/** A reply up to this size is read before it is sent. */
const wholeBytes = 8 * 1024 * 1024;
/** How much of it is read before it looks again whether it may still be sent. */
const stepBytes = 1024 * 1024;
const chunkBytes = 64 * 1024;

function disposition(kind: "inline" | "attachment", name: string) {
	const ascii = name.replace(/[^\w .()+-]/g, "_");
	const encoded = encodeURIComponent(name).replace(
		/['()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Null if `stop` aborts first. */
async function readWhole({ handle }: MediaFile, start: number, length: number, stop: AbortSignal) {
	const bytes = new Uint8Array(length);
	let read = 0;
	while (read < length) {
		const step = Math.min(stepBytes, length - read);
		const { bytesRead } = await handle.read(bytes, read, step, start + read).catch((error) => {
			if (stop.aborted) return { bytesRead: 0 };
			throw error;
		});
		if (stop.aborted) return null;
		if (!bytesRead) throw new Error("The file is shorter than expected.");
		read += bytesRead;
	}
	return bytes;
}

/**
 * Send a private file, in full or the range asked for. It stops when `signal` aborts, and gives null
 * if that is before the reply starts.
 *
 * Bun 1.5.0 sends a streamed body without its `Content-Length`. Every range and most images are small
 * enough to send whole, which keeps it. A larger file is streamed, so it can still be stopped.
 */
export async function fileReply(
	request: Request,
	file: MediaFile,
	{ signal, download = false }: { signal: AbortSignal; download?: boolean },
) {
	const { name, type, size, handle } = file;
	const shown = !download && shownAs(type);
	const headers = new Headers({
		...mediaHeaders,
		"content-type": shown ? type : "application/octet-stream",
		"content-disposition": disposition(shown ? "inline" : "attachment", name),
		"accept-ranges": download ? "none" : "bytes",
	});
	const range = download ? null : byteRange(request.headers.get("range"), size);
	const empty = async (status: number) => {
		await handle.close();
		return new Response(null, { status, headers });
	};
	if (range === "unsatisfiable") {
		headers.set("content-range", `bytes */${size}`);
		return empty(416);
	}
	const start = range?.[0] ?? 0;
	const end = range ? Math.min(range[1], start + maxRangeBytes - 1) : size - 1;
	const length = end - start + 1;
	const status = range ? 206 : 200;
	if (range) headers.set("content-range", `bytes ${start}-${end}/${size}`);
	if (request.method === "HEAD") headers.set("content-length", String(length));
	if (request.method === "HEAD" || !size) return empty(status);
	const stop = AbortSignal.any([request.signal, signal]);
	if (stop.aborted) {
		await handle.close();
		return null;
	}
	if (length <= wholeBytes) {
		const bytes = await readWhole(file, start, length, stop).finally(() => handle.close());
		return bytes && !stop.aborted ? new Response(bytes, { status, headers }) : null;
	}

	let position = start;
	let closed: Promise<void> | undefined;
	const close = () => {
		stop.removeEventListener("abort", abort);
		closed ??= handle.close();
		return closed;
	};
	let abort = () => {};
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			abort = () => {
				controller.error(new Error("The file was closed."));
				void close();
			};
			stop.addEventListener("abort", abort, { once: true });
		},
		async pull(controller) {
			const chunk = new Uint8Array(Math.min(chunkBytes, end - position + 1));
			const { bytesRead } = await handle.read(chunk, 0, chunk.length, position).catch(() => ({
				bytesRead: 0,
			}));
			if (closed) return;
			if (!bytesRead) return abort();
			position += bytesRead;
			controller.enqueue(chunk.subarray(0, bytesRead));
			if (position > end) {
				controller.close();
				await close();
			}
		},
		cancel: () => close(),
	});
	return new Response(body, { status, headers });
}
