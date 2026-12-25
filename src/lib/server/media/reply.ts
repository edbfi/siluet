import { byteRange } from "../../media/range";
import { shownAs } from "../../media/types";
import { mediaHeaders } from "../http/security-headers";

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
const chunkBytes = 64 * 1024;

function disposition(kind: "inline" | "attachment", name: string) {
	const ascii = name.replace(/[^\w .()+-]/g, "_");
	const encoded = encodeURIComponent(name).replace(
		/['()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Send a private file, in full or the range asked for. It stops when `signal` aborts. */
export async function fileReply(
	request: Request,
	{ name, type, size, handle }: MediaFile,
	{ signal, download = false }: { signal: AbortSignal; download?: boolean },
) {
	const shown = !download && shownAs(type);
	const headers = new Headers({
		...mediaHeaders,
		"content-type": shownAs(type) ? type : "application/octet-stream",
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
	headers.set("content-length", String(end - start + 1));
	if (range) headers.set("content-range", `bytes ${start}-${end}/${size}`);
	if (request.method === "HEAD" || !size) return empty(range ? 206 : 200);

	const stop = AbortSignal.any([request.signal, signal]);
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
			if (stop.aborted) abort();
			else stop.addEventListener("abort", abort, { once: true });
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
	return new Response(body, { status: range ? 206 : 200, headers });
}
